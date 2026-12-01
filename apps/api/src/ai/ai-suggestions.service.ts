import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { Prisma } from '../generated/prisma/client.js';
import { InboxService } from '../inbox/inbox.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { ReceiptsService } from '../receipts/receipts.service.js';
import { AiProviderError, classifyProductsBatch } from './ai-provider.js';
import {
  aiBatchSize,
  aiConnection,
  aiCredential,
  aiRetryIntervalMinutes,
  AI_BATCH_SIZE_DEFAULT,
  AI_SETTINGS_KEY,
  readAiSettings,
} from './ai-settings.js';
import type { ProductClassification, ProductSuggestion } from './product-suggestion.js';

export const AI_BATCH_SIZE = AI_BATCH_SIZE_DEFAULT;

type ClassificationInput = { id: string; rawName: string; merchantName: string | null; receiptId: string };
type PendingRow = { id: string; rawName: string; merchantName: string | null; retryToken: string | null };
export type PendingAiBatch = { ids: string[]; fingerprint: string };

// PostgreSQL holds pending work. Transient provider failures can be retried after aiRetryAfter;
// completed null classifications and non-retryable rejections wait for a settings change or manual check.
function pendingItems(revision: string, now: Date) {
  return Prisma.sql`
    FROM inbox_items AS item
      JOIN receipt_items AS line ON line.id = item.entity_id
      JOIN receipts AS receipt ON receipt.id = line.receipt_id
      LEFT JOIN merchants AS merchant ON merchant.id = receipt.merchant_id
    WHERE item.type = 'UNKNOWN_PRODUCT' AND item.status = 'OPEN' AND item.entity_type = 'RECEIPT_ITEM'
      AND line.kind = 'ITEM' AND line.product_id IS NULL AND btrim(line.raw_name) <> ''
      AND (
        (item.payload->>'aiAttemptedRevision') IS DISTINCT FROM ${revision}
        OR (
          (item.payload->>'aiRetryAfter') ~ '^\\d{4}-\\d{2}-\\d{2}T'
          AND (item.payload->>'aiRetryAfter')::timestamptz <= ${now}
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM inbox_items AS suggestion
        WHERE suggestion.type = 'AI_SUGGESTION' AND suggestion.entity_id = item.entity_id
      )`;
}

@Injectable()
export class AiSuggestionsService {
  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly inbox: InboxService,
    private readonly receipts: ReceiptsService,
  ) {}

  async isReady(): Promise<boolean> {
    return (await this.activeProvider()) !== null;
  }

  async pending() {
    const active = await this.activeProvider();
    if (!active) return null;
    const now = new Date();
    const rowLimit = Math.max(500, active.batchSize * 5);
    const rows = await this.prisma.$queryRaw<PendingRow[]>`
      SELECT item.id, line.raw_name AS "rawName", merchant.name AS "merchantName",
        item.payload->>'aiRetryAfter' AS "retryToken"
      ${pendingItems(active.revision, now)}
      ORDER BY receipt.id, item.id
      LIMIT ${rowLimit}
    `;
    const groups = new Map<string, PendingRow[]>();
    for (const row of rows) {
      const key = `${row.merchantName ?? ''}\0${row.rawName}`;
      const list = groups.get(key);
      if (list) list.push(row);
      else groups.set(key, [row]);
    }
    const grouped = [...groups.values()];
    const batches: PendingAiBatch[] = [];
    for (let offset = 0; offset < grouped.length; offset += active.batchSize) {
      const chunkRows = grouped.slice(offset, offset + active.batchSize).flat();
      const ids = chunkRows.map((row) => row.id);
      const tokenSeed = [...chunkRows]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((row) => `${row.id}:${row.retryToken ?? 'initial'}`)
        .join(',');
      const fingerprint = createHash('sha256').update(tokenSeed).digest('hex').slice(0, 16);
      batches.push({ ids, fingerprint });
    }
    return { revision: active.revision, batches };
  }

  async resetPendingForManualCheck(): Promise<number> {
    const nowIso = new Date().toISOString();
    const payload = JSON.stringify({ aiRetryAfter: nowIso });
    return this.prisma.$executeRaw`
      UPDATE inbox_items AS item
      SET payload = ${payload}::jsonb
      FROM receipt_items AS line
      WHERE line.id = item.entity_id
        AND item.type = 'UNKNOWN_PRODUCT'
        AND item.status = 'OPEN'
        AND item.entity_type = 'RECEIPT_ITEM'
        AND line.kind = 'ITEM'
        AND line.product_id IS NULL
        AND btrim(line.raw_name) <> ''
        AND NOT EXISTS (
          SELECT 1 FROM inbox_items AS suggestion
          WHERE suggestion.type = 'AI_SUGGESTION' AND suggestion.entity_id = item.entity_id
        )
    `;
  }

  async process(id: string, revision: string, signal: AbortSignal, retry: boolean) {
    await this.processBatch([id], revision, signal, retry);
  }

  async processBatch(ids: string[], revision: string, signal: AbortSignal, retry: boolean) {
    if (!ids.length) return;
    const active = await this.activeProvider();
    if (active?.revision !== revision) return;
    const loaded = await this.inputs(ids, revision, new Date(), this.prisma);
    if (!loaded.length) return;

    const groups = new Map<string, ClassificationInput[]>();
    for (const item of loaded) {
      const key = `${item.merchantName ?? ''}\0${item.rawName}`;
      const list = groups.get(key);
      if (list) list.push(item);
      else groups.set(key, [item]);
    }
    const grouped = [...groups.values()];

    for (let offset = 0; offset < grouped.length; offset += active.batchSize) {
      const chunk = grouped.slice(offset, offset + active.batchSize);
      const uniqueInputs = chunk.map((group) => ({
        rawName: group[0]!.rawName,
        merchantName: group[0]!.merchantName,
      }));
      let classifications: (ProductClassification | null)[];
      try {
        classifications = await classifyProductsBatch(active.connection, uniqueInputs, signal);
        if (signal.aborted) throw new AiProviderError('AI_TIMEOUT');
      } catch (error) {
        if (error instanceof AiProviderError && (!retry || !error.retryable)) {
          const retryAfter = error.retryable && active.retryIntervalMinutes > 0
            ? new Date(Date.now() + active.retryIntervalMinutes * 60_000).toISOString()
            : null;
          for (const group of grouped.slice(offset)) {
            for (const item of group) {
              await this.complete(item.id, revision, item, null, retryAfter);
            }
          }
        }
        throw error;
      }
      for (const [index, group] of chunk.entries()) {
        const classification = classifications[index] ?? null;
        for (const item of group) {
          await this.complete(item.id, revision, item, classification, null);
        }
      }
    }
  }

  private async activeProvider() {
    const settings = readAiSettings(await this.prisma.setting.findUnique({ where: { key: AI_SETTINGS_KEY } }));
    const connection = aiConnection(settings, aiCredential(settings, this.config));
    return connection && settings.updatedAt
      ? {
        connection,
        revision: settings.updatedAt,
        batchSize: aiBatchSize(settings),
        retryIntervalMinutes: aiRetryIntervalMinutes(settings),
      }
      : null;
  }

  private async inputs(ids: string[], revision: string, now: Date, tx: Prisma.TransactionClient) {
    return tx.$queryRaw<ClassificationInput[]>`
      SELECT item.id, line.raw_name AS "rawName", merchant.name AS "merchantName", receipt.id AS "receiptId"
      ${pendingItems(revision, now)} AND item.id = ANY(${ids}::uuid[])
      ORDER BY receipt.id, item.id
    `;
  }

  private async input(id: string, revision: string, now: Date, tx: Prisma.TransactionClient) {
    const [input] = await this.inputs([id], revision, now, tx);
    return input;
  }

  private async complete(
    id: string,
    revision: string,
    input: ClassificationInput,
    classification: ProductClassification | null,
    retryAfter: string | null,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.receipts.lockReceipt(input.receiptId, tx);
      const [settings] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT updated_at AS "updatedAt" FROM settings WHERE key = ${AI_SETTINGS_KEY} FOR SHARE
      `;
      if (settings?.updatedAt.toISOString() !== revision) return;
      const current = await this.input(id, revision, new Date(), tx);
      if (!current || current.rawName !== input.rawName || current.merchantName !== input.merchantName) return;
      const suggestion = classification && await this.catalogueSuggestion(classification, tx);
      await this.inbox.recordProductClassification(id, revision, suggestion, tx, retryAfter);
    });
  }

  private async catalogueSuggestion(
    { productName, categoryName, defaultUnit, variant, confidence }: ProductClassification,
    tx: Prisma.TransactionClient,
  ): Promise<ProductSuggestion | null> {
    const products = await tx.product.findMany({
      where: { name: { equals: productName, mode: 'insensitive' }, isActive: true },
      select: { id: true },
      take: 2,
    });
    if (products.length > 1) return null;
    const [product] = products;
    if (product) {
      if (!variant) return { confidence, productId: product.id };
      const known = await tx.productVariant.findUnique({
        where: { productId_name: { productId: product.id, name: variant.name } },
      });
      if (!known) return { confidence, productId: product.id, variant };
      return known.sizeUnit === variant.sizeUnit && known.sizeAmount.equals(variant.sizeAmount.replace(',', '.'))
        ? { confidence, productId: product.id, productVariantId: known.id }
        : null;
    }

    const categoryMatch = { equals: categoryName ?? undefined, mode: 'insensitive' } as const;
    const categories = categoryName ? await tx.category.findMany({
      where: { OR: [{ nameSk: categoryMatch }, { nameEn: categoryMatch }], deletedAt: null },
      select: { id: true },
      take: 2,
    }) : [];
    const [category] = categories;
    return {
      confidence, productName,
      ...(categories.length === 1 && category ? { categoryId: category.id } : {}),
      ...(categoryName ? { categoryName } : {}),
      ...(defaultUnit ? { defaultUnit } : {}),
      ...(variant ? { variant } : {}),
    };
  }
}
