import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { PrismaService } from '../prisma/prisma.module.js';

export const FOOD_DEFAULT_PAGE_SIZE = 50;
export const FOOD_MAX_PAGE_SIZE = 100;

export type FoodFeed = 'catalogue' | 'purchases' | 'offers';

interface FeedCursor {
  after: bigint;
  through: bigint | null;
  initial: boolean;
}

interface FeedEvent {
  position: bigint;
  entityId: string;
  version: number;
  writtenAt: Date;
  payload: Record<string, unknown> | null;
}

const identityFields = {
  catalogue: 'productId',
  purchases: 'lineId',
  offers: 'offerId',
} satisfies Record<FoodFeed, string>;

const maxPosition = 9223372036854775807n;

function position(text: unknown): bigint | null {
  if (typeof text !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(text)) return null;
  const parsed = BigInt(text);
  return parsed <= maxPosition ? parsed : null;
}

function invalidCursor() {
  return new BadRequestException({ error: 'INVALID_FOOD_CURSOR', message: 'Invalid food feed cursor' });
}

@Injectable()
export class FoodFeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async page(feed: FoodFeed, cursor?: string, pageSize = FOOD_DEFAULT_PAGE_SIZE) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > FOOD_MAX_PAGE_SIZE) {
      throw new BadRequestException({ error: 'INVALID_FOOD_PAGE_SIZE', message: 'Invalid food feed page size' });
    }
    const { after, through, initial } = this.decodeCursor(feed, cursor);

    // Event writers are serialized through commit. Any row committed after
    // this watermark has a greater position and belongs to the next snapshot.
    const [head] = await this.prisma.$queryRaw<{ watermark: bigint }[]>`
      SELECT coalesce(max(position), 0::bigint) AS watermark
      FROM service_food_feed_events
      WHERE feed = ${feed}
    `;
    const watermark = through ?? head.watermark;
    if (after > watermark || watermark > head.watermark) {
      throw invalidCursor();
    }

    // Keep positions fixed for replay, but apply withdrawals immediately:
    // never return a historic payload for an ID that has become ineligible.
    const rows = await this.prisma.$queryRaw<FeedEvent[]>`
      SELECT event.position, event.entity_id AS "entityId",
             CASE WHEN current_event.payload IS NULL THEN current_event.version ELSE event.version END AS version,
             CASE WHEN current_event.payload IS NULL THEN current_event.written_at ELSE event.written_at END AS "writtenAt",
             CASE WHEN current_event.payload IS NULL THEN NULL ELSE event.payload END AS payload
      FROM service_food_feed_events event
      CROSS JOIN LATERAL (
        SELECT latest.version, latest.written_at, latest.payload
        FROM service_food_feed_events latest
        WHERE latest.feed = event.feed AND latest.entity_id = event.entity_id
        ORDER BY latest.position DESC LIMIT 1
      ) current_event
      WHERE event.feed = ${feed}
        AND event.position > ${after} AND event.position <= ${watermark}
        AND (NOT ${initial} OR (event.payload IS NOT NULL AND current_event.payload IS NOT NULL))
        AND (
          event.payload IS NULL OR current_event.payload IS NULL OR EXISTS (
            SELECT 1 FROM service_food_products product
            WHERE product.id = (event.payload ->> 'productId')::uuid
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM service_food_feed_events newer
          WHERE newer.feed = event.feed AND newer.entity_id = event.entity_id
            AND newer.position > event.position AND newer.position <= ${watermark}
        )
      ORDER BY event.position
      LIMIT ${pageSize + 1}
    `;
    const hasMore = rows.length > pageSize;
    const pageRows = rows.slice(0, pageSize);

    return {
      items: pageRows.map(({ entityId, payload, version, writtenAt }) => ({
        ...payload,
        [identityFields[feed]]: entityId,
        ...(feed === 'purchases' ? { lineVersion: version } : {}),
        updatedAt: writtenAt.toISOString(),
        deleted: payload === null,
      })),
      snapshotWatermark: watermark.toString(),
      nextCursor: this.encodeCursor(feed, hasMore ? {
        after: pageRows[pageRows.length - 1].position,
        through: watermark,
        initial,
      } : { after: watermark, through: null, initial: false }),
      hasMore,
    };
  }

  private sign(encoded: string) {
    return createHmac('sha256', this.config.get('JWT_SECRET'))
      .update('monet:service:food:cursor:v1:')
      .update(encoded)
      .digest();
  }

  private encodeCursor(feed: FoodFeed, { after, through, initial }: FeedCursor) {
    const encoded = Buffer.from(JSON.stringify({
      feed,
      after: after.toString(),
      through: through?.toString() ?? null,
      initial,
    })).toString('base64url');
    return `${encoded}.${this.sign(encoded).toString('base64url')}`;
  }

  private decodeCursor(feed: FoodFeed, cursor?: string): FeedCursor {
    if (cursor === undefined) return { after: 0n, through: null, initial: true };

    if (cursor.length > 256 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)) {
      throw invalidCursor();
    }

    const [encoded, supplied] = cursor.split('.');
    const signature = Buffer.from(supplied, 'base64url');
    if (signature.toString('base64url') !== supplied || !timingSafeEqual(this.sign(encoded), signature)) {
      throw invalidCursor();
    }

    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
      const after = position(parsed.after);
      const through = position(parsed.through);
      const { initial } = parsed;
      if (
        parsed.feed === feed && after !== null && typeof initial === 'boolean' &&
        (through !== null ? after <= through : parsed.through === null && !initial)
      ) return { after, through, initial };
    } catch {
      throw invalidCursor();
    }
    throw invalidCursor();
  }
}
