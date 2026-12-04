import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { parseCategorySuggestion } from '../categories/category-names.js';
import { AppConfig } from '../config/app-config.js';
import { Prisma } from '../generated/prisma/client.js';
import { InboxService } from '../inbox/inbox.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { normalizeComparable, normalizeName } from '../products/item-mappings.service.js';
import { ReceiptsService } from '../receipts/receipts.service.js';
import { sizeFromName } from '../receipts/units.js';
import { AiCheckRealtimeService, type AiCheckItemSeed } from './ai-check-realtime.service.js';
import { type AiCategoryPromptEntry, AiProviderError, classifyProductsBatch } from './ai-provider.js';
import {
  aiBatchSize,
  aiConnection,
  aiCredential,
  aiRetryIntervalMinutes,
  AI_BATCH_SIZE_DEFAULT,
  AI_SETTINGS_KEY,
  readAiSettings,
} from './ai-settings.js';
import { suggestionSchema, type ProductClassification, type ProductSuggestion } from './product-suggestion.js';

export const AI_BATCH_SIZE = AI_BATCH_SIZE_DEFAULT;

type ClassificationInput = {
  id: string;
  rawName: string;
  merchantId: string | null;
  merchantName: string | null;
  receiptId: string;
  accountId: string | null;
};
type PendingRow = {
  id: string;
  receiptId: string;
  accountId: string | null;
  rawName: string;
  merchantName: string | null;
  retryToken: string | null;
};
export type PendingAiBatch = { ids: string[]; fingerprint: string; items: AiCheckItemSeed[] };

function toSeed(input: {
  id: string;
  receiptId: string;
  accountId: string | null;
  rawName: string;
  merchantName: string | null;
}): AiCheckItemSeed {
  return {
    id: input.id,
    receiptId: input.receiptId,
    accountId: input.accountId,
    rawName: input.rawName,
    merchantName: input.merchantName,
  };
}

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
    @Optional() private readonly realtime?: AiCheckRealtimeService,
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
      SELECT item.id, receipt.id AS "receiptId", receipt.account_id AS "accountId",
        line.raw_name AS "rawName", merchant.name AS "merchantName",
        item.payload->>'aiRetryAfter' AS "retryToken"
      ${pendingItems(active.revision, now)}
      ORDER BY receipt.id, item.id
      LIMIT ${rowLimit}
    `;
    const groups = new Map<string, PendingRow[]>();
    for (const row of rows) {
      const key = `${normalizeName(row.merchantName ?? '')}\0${normalizeName(row.rawName)}`;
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
      batches.push({ ids, fingerprint, items: chunkRows.map(toSeed) });
    }
    return { revision: active.revision, batches };
  }

  async resetPendingForManualCheck(includeOpenSuggestions = false): Promise<number> {
    const nowIso = new Date().toISOString();
    const payload = JSON.stringify({ aiRetryAfter: nowIso });
    return this.prisma.$transaction(async (tx) => {
      if (includeOpenSuggestions) {
        const reopened = await tx.$queryRaw<{ entityId: string }[]>`
          SELECT suggestion.entity_id AS "entityId"
          FROM inbox_items AS suggestion
            JOIN receipt_items AS line ON line.id = suggestion.entity_id
          WHERE suggestion.type = 'AI_SUGGESTION'
            AND suggestion.status = 'OPEN'
            AND suggestion.entity_type = 'RECEIPT_ITEM'
            AND line.kind = 'ITEM'
            AND line.product_id IS NULL
            AND btrim(line.raw_name) <> ''
        `;
        if (reopened.length) {
          const entityIds = reopened.map((row) => row.entityId);
          await tx.inboxItem.deleteMany({
            where: {
              type: 'AI_SUGGESTION',
              status: 'OPEN',
              entityType: 'RECEIPT_ITEM',
              entityId: { in: entityIds },
            },
          });
          await tx.inboxItem.createMany({
            data: entityIds.map((entityId) => ({
              type: 'UNKNOWN_PRODUCT',
              entityType: 'RECEIPT_ITEM',
              entityId,
              payload: { aiRetryAfter: nowIso },
            })),
            skipDuplicates: true,
          });
          await tx.inboxItem.updateMany({
            where: {
              type: 'UNKNOWN_PRODUCT',
              entityType: 'RECEIPT_ITEM',
              entityId: { in: entityIds },
            },
            data: { status: 'OPEN', resolvedAt: null, resolvedBy: null, payload: { aiRetryAfter: nowIso } },
          });
        }
      }
      return tx.$executeRaw`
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
    });
  }

  async process(id: string, revision: string, signal: AbortSignal, retry: boolean) {
    await this.processBatch([id], revision, signal, retry);
  }

  async processBatch(ids: string[], revision: string, signal: AbortSignal, retry: boolean) {
    if (!ids.length) return;
    const active = await this.activeProvider();
    if (active?.revision !== revision) {
      this.realtime?.markSkipped(ids);
      return;
    }
    const loaded = await this.inputs(ids, revision, new Date(), this.prisma);
    if (!loaded.length) {
      this.realtime?.markSkipped(ids);
      return;
    }
    if (loaded.length < ids.length) {
      const loadedSet = new Set(loaded.map((item) => item.id));
      this.realtime?.markSkipped(ids.filter((id) => !loadedSet.has(id)));
    }
    this.realtime?.markProcessing(loaded.map(toSeed));

    const groups = new Map<string, ClassificationInput[]>();
    for (const item of loaded) {
      const key = `${normalizeName(item.merchantName ?? '')}\0${normalizeName(item.rawName)}`;
      const list = groups.get(key);
      if (list) list.push(item);
      else groups.set(key, [item]);
    }
    const grouped = [...groups.values()];
    const [promptCategories, promptProducts] = await Promise.all([
      this.promptCategories(),
      this.promptProducts(grouped.map((group) => group[0]!.rawName)),
    ]);

    for (let offset = 0; offset < grouped.length; offset += active.batchSize) {
      const chunk = grouped.slice(offset, offset + active.batchSize);
      const localHits = await this.localSuggestionsForChunk(chunk);
      const needsAi: { group: ClassificationInput[] }[] = [];

      for (const group of chunk) {
        const key = `${group[0]!.merchantId ?? ''}\0${normalizeName(group[0]!.rawName)}`;
        const local = localHits.get(key);
        if (local) {
          for (const item of group) {
            const outcome = await this.completeSuggestion(item.id, revision, item, local.suggestion, null);
            if (!outcome.recorded) {
              this.realtime?.markSkipped([item.id]);
            } else {
              this.realtime?.markSuggested(toSeed(item), 'LOCAL', {
                productName: local.productName ?? item.rawName,
                confidence: local.suggestion.confidence,
              });
            }
          }
        } else {
          needsAi.push({ group });
        }
      }

      if (!needsAi.length) continue;

      const uniqueInputs = needsAi.map(({ group }) => ({
        rawName: group[0]!.rawName,
        merchantName: group[0]!.merchantName,
      }));
      let classifications: (ProductClassification | null)[];
      try {
        classifications = await classifyProductsBatch(
          active.connection,
          uniqueInputs,
          signal,
          promptCategories,
          promptProducts,
        );
        if (signal.aborted) throw new AiProviderError('AI_TIMEOUT');
      } catch (error) {
        const remainingGroups = [...needsAi.map(({ group }) => group), ...grouped.slice(offset + active.batchSize)];
        if (error instanceof AiProviderError && (!retry || !error.retryable || error.rateLimited)) {
          const retryAfter = error.retryable && active.retryIntervalMinutes > 0
            ? new Date(Date.now() + active.retryIntervalMinutes * 60_000).toISOString()
            : null;
          for (const group of remainingGroups) {
            for (const item of group) {
              await this.complete(item.id, revision, item, null, retryAfter);
            }
          }
        }
        this.realtime?.markBatchFailed(remainingGroups.flat().map(toSeed), error, retry);
        throw error;
      }
      for (const [index, { group }] of needsAi.entries()) {
        const classification = classifications[index] ?? null;
        for (const item of group) {
          const outcome = await this.complete(item.id, revision, item, classification, null);
          if (!outcome.recorded) {
            this.realtime?.markSkipped([item.id]);
          } else if (outcome.suggested) {
            this.realtime?.markSuggested(toSeed(item), 'AI', {
              productName: outcome.productName ?? classification?.productName,
              confidence: outcome.confidence,
            });
          } else {
            this.realtime?.markUnmatched(toSeed(item), 'AI');
          }
        }
      }
    }
  }

  private async promptCategories(): Promise<AiCategoryPromptEntry[]> {
    const rows = await this.prisma.category.findMany({
      where: { deletedAt: null },
      select: { id: true, nameSk: true, nameEn: true, parentId: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ancestorPath = (parentId: string | null): string | null => {
      const parts: string[] = [];
      let current = parentId;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const parent = byId.get(current);
        if (!parent) break;
        parts.unshift(parent.nameSk);
        current = parent.parentId;
      }
      return parts.length ? parts.join(' > ') : null;
    };
    return rows.map((row) => ({
      nameSk: row.nameSk,
      nameEn: row.nameEn,
      parentName: ancestorPath(row.parentId),
    }));
  }

  private async promptProducts(batchRawNames: string[] = []): Promise<string[]> {
    const rows = await this.prisma.product.findMany({
      where: { isActive: true },
      select: { name: true, updatedAt: true, _count: { select: { receiptItems: true } } },
      orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
      take: 500,
    });
    const queryTokens = new Set(
      batchRawNames
        .flatMap((raw) => normalizeComparable(raw).split(/[^a-z0-9]+/))
        .filter((token) => token.length >= 3),
    );
    const ranked = rows.map((row) => {
      const productTokens = normalizeComparable(row.name)
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3);
      const overlap = productTokens.reduce((hits, token) => hits + (queryTokens.has(token) ? 1 : 0), 0);
      return {
        name: row.name,
        overlap,
        usage: row._count.receiptItems,
        updatedAt: row.updatedAt.getTime(),
      };
    });
    ranked.sort((a, b) =>
      (b.overlap - a.overlap)
      || (b.usage - a.usage)
      || (b.updatedAt - a.updatedAt)
      || a.name.localeCompare(b.name),
    );
    return ranked.slice(0, 150).map((row) => row.name);
  }

  private async localSuggestionsForChunk(
    chunk: ClassificationInput[][],
  ): Promise<Map<string, { suggestion: ProductSuggestion; productName?: string }>> {
    const resolved = new Map<string, { suggestion: ProductSuggestion; productName?: string }>();
    const merchantIds = [...new Set(chunk.flatMap((group) => (group[0]!.merchantId ? [group[0]!.merchantId] : [])))];

    if (merchantIds.length) {
      const openSuggestions = await this.prisma.$queryRaw<{
        merchantId: string | null;
        rawName: string;
        payload: Prisma.JsonValue;
      }[]>`
        SELECT receipt.merchant_id AS "merchantId", line.raw_name AS "rawName", item.payload
        FROM inbox_items AS item
          JOIN receipt_items AS line ON line.id = item.entity_id
          JOIN receipts AS receipt ON receipt.id = line.receipt_id
        WHERE item.type = 'AI_SUGGESTION'
          AND item.status = 'OPEN'
          AND item.entity_type = 'RECEIPT_ITEM'
          AND receipt.merchant_id = ANY(${merchantIds}::uuid[])
        ORDER BY item.created_at DESC, item.id DESC
        LIMIT 500
      `;
      const productIds = new Set<string>();
      const candidates = new Map<string, ProductSuggestion>();
      for (const row of openSuggestions) {
        const key = `${row.merchantId ?? ''}\0${normalizeName(row.rawName)}`;
        if (candidates.has(key)) continue;
        const parsed = suggestionSchema.safeParse(row.payload);
        if (!parsed.success) continue;
        candidates.set(key, parsed.data);
        if (parsed.data.productId) productIds.add(parsed.data.productId);
      }
      const activeProducts = productIds.size
        ? new Map((await this.prisma.product.findMany({
            where: { id: { in: [...productIds] }, isActive: true },
            select: { id: true, name: true },
          })).map((product) => [product.id, product.name]))
        : new Map<string, string>();
      for (const [key, suggestion] of candidates) {
        if (!suggestion.productId) {
          resolved.set(key, { suggestion, productName: suggestion.productName });
        } else {
          const activeName = activeProducts.get(suggestion.productId);
          if (activeName) resolved.set(key, { suggestion, productName: activeName });
        }
      }
    }

    const unresolved = chunk.filter((group) => {
      const key = `${group[0]!.merchantId ?? ''}\0${normalizeName(group[0]!.rawName)}`;
      return !resolved.has(key);
    });
    if (!unresolved.length) return resolved;

    const normalizedTargets = new Set(unresolved.map((group) => normalizeName(group[0]!.rawName)));
    const products = await this.prisma.product.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        variants: { select: { id: true, sizeAmount: true, sizeUnit: true } },
      },
    });
    const productsByNormalized = new Map<string, typeof products>();
    for (const product of products) {
      const norm = normalizeName(product.name);
      if (!normalizedTargets.has(norm)) continue;
      const list = productsByNormalized.get(norm);
      if (list) list.push(product);
      else productsByNormalized.set(norm, [product]);
    }
    for (const group of unresolved) {
      const rawName = group[0]!.rawName;
      const key = `${group[0]!.merchantId ?? ''}\0${normalizeName(rawName)}`;
      const matches = productsByNormalized.get(normalizeName(rawName));
      if (matches?.length !== 1) continue;
      const product = matches[0]!;
      const size = sizeFromName(rawName);
      const matchedVariants = size
        ? product.variants.filter((v) => v.sizeUnit === size.unit && v.sizeAmount.equals(size.amount))
        : [];
      resolved.set(key, {
        suggestion: {
          confidence: 1,
          productId: product.id,
          ...(matchedVariants.length === 1 ? { productVariantId: matchedVariants[0]!.id } : {}),
        },
        productName: product.name,
      });
    }

    return resolved;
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
      SELECT item.id, line.raw_name AS "rawName", receipt.merchant_id AS "merchantId",
        merchant.name AS "merchantName", receipt.id AS "receiptId", receipt.account_id AS "accountId"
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
  ): Promise<{ recorded: boolean; suggested: boolean; productName?: string; confidence?: number }> {
    return this.prisma.$transaction(async (tx) => {
      await this.receipts.lockReceipt(input.receiptId, tx);
      const [settings] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT updated_at AS "updatedAt" FROM settings WHERE key = ${AI_SETTINGS_KEY} FOR SHARE
      `;
      if (settings?.updatedAt.toISOString() !== revision) {
        return { recorded: false, suggested: false };
      }
      const current = await this.input(id, revision, new Date(), tx);
      if (!current || current.rawName !== input.rawName || current.merchantName !== input.merchantName) {
        return { recorded: false, suggested: false };
      }
      const resolved = classification ? await this.catalogueSuggestion(classification, tx) : null;
      const suggestion = resolved?.suggestion ?? null;
      await this.inbox.recordProductClassification(id, revision, suggestion, tx, retryAfter);
      if (!suggestion) return { recorded: true, suggested: false };
      return {
        recorded: true,
        suggested: true,
        productName: resolved?.productName ?? suggestion.productName,
        confidence: suggestion.confidence,
      };
    });
  }

  private async completeSuggestion(
    id: string,
    revision: string,
    input: ClassificationInput,
    suggestion: ProductSuggestion,
    retryAfter: string | null,
  ): Promise<{ recorded: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      await this.receipts.lockReceipt(input.receiptId, tx);
      const [settings] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT updated_at AS "updatedAt" FROM settings WHERE key = ${AI_SETTINGS_KEY} FOR SHARE
      `;
      if (settings?.updatedAt.toISOString() !== revision) {
        return { recorded: false };
      }
      const current = await this.input(id, revision, new Date(), tx);
      if (!current || current.rawName !== input.rawName || current.merchantName !== input.merchantName) {
        return { recorded: false };
      }
      await this.inbox.recordProductClassification(id, revision, suggestion, tx, retryAfter);
      return { recorded: true };
    });
  }

  private async catalogueSuggestion(
    {
      productName,
      categoryName,
      categoryNameSk,
      categoryNameEn,
      parentCategoryName,
      defaultUnit,
      variant,
      confidence,
    }: ProductClassification,
    tx: Prisma.TransactionClient,
  ): Promise<{ suggestion: ProductSuggestion; productName: string } | null> {
    const products = await tx.product.findMany({
      where: { name: { equals: productName, mode: 'insensitive' }, isActive: true },
      select: { id: true, name: true },
      take: 2,
    });
    if (products.length > 1) return null;
    const [product] = products;
    if (product) {
      if (!variant) return { suggestion: { confidence, productId: product.id }, productName: product.name };
      const targetNorm = normalizeComparable(variant.name);
      const existingVariants = await tx.productVariant.findMany({
        where: { productId: product.id },
        select: { id: true, name: true, sizeAmount: true, sizeUnit: true },
      });
      const known =
        existingVariants.find((entry) => entry.name === variant.name)
        ?? existingVariants.find((entry) => normalizeComparable(entry.name) === targetNorm);
      if (!known) return { suggestion: { confidence, productId: product.id, variant }, productName: product.name };
      return known.sizeUnit === variant.sizeUnit && known.sizeAmount.equals(variant.sizeAmount.replace(',', '.'))
        ? { suggestion: { confidence, productId: product.id, productVariantId: known.id }, productName: product.name }
        : { suggestion: { confidence, productId: product.id }, productName: product.name };
    }

    const parsedCategory = parseCategorySuggestion({
      name: categoryName,
      nameSk: categoryNameSk,
      nameEn: categoryNameEn,
      parentName: parentCategoryName,
    });
    const candidateNames = parsedCategory?.leafCandidates ?? [];
    const categories = candidateNames.length
      ? await tx.category.findMany({
          where: {
            deletedAt: null,
            OR: candidateNames.flatMap((candidate) => [
              { nameSk: { equals: candidate, mode: 'insensitive' as const } },
              { nameEn: { equals: candidate, mode: 'insensitive' as const } },
            ]),
          },
          select: { id: true, nameSk: true, nameEn: true, parentId: true },
          take: 5,
        })
      : [];
    let matchedCategory = categories.length === 1 ? categories[0] : undefined;
    if (!matchedCategory && categories.length > 1 && parsedCategory?.parentSegments.length) {
      const expectedParent = parsedCategory.parentSegments.at(-1)!;
      const parentRows = await tx.category.findMany({
        where: {
          deletedAt: null,
          OR: expectedParent.candidates.flatMap((candidate) => [
            { nameSk: { equals: candidate, mode: 'insensitive' as const } },
            { nameEn: { equals: candidate, mode: 'insensitive' as const } },
          ]),
        },
        select: { id: true },
      });
      const parentIds = new Set(parentRows.map((row) => row.id));
      const underParent = categories.filter((cat) => cat.parentId && parentIds.has(cat.parentId));
      if (underParent.length === 1) matchedCategory = underParent[0];
    }
    const matchedCategoryId = matchedCategory?.id;
    const displayCategoryName = parsedCategory?.displayName ?? categoryName ?? categoryNameSk ?? categoryNameEn ?? undefined;
    const normalizedSk = parsedCategory?.nameSk ?? categoryNameSk ?? undefined;
    const normalizedEn = parsedCategory?.nameEn ?? categoryNameEn ?? undefined;
    const normalizedParent = parsedCategory?.parentSegments.length
      ? parsedCategory.parentSegments.map((segment) => segment.sk).join(' > ')
      : (parentCategoryName ?? undefined);
    return {
      suggestion: {
        confidence,
        productName,
        ...(matchedCategoryId ? { categoryId: matchedCategoryId } : {}),
        ...(displayCategoryName ? { categoryName: displayCategoryName } : {}),
        ...(!matchedCategoryId && normalizedSk ? { categoryNameSk: normalizedSk } : {}),
        ...(!matchedCategoryId && normalizedEn ? { categoryNameEn: normalizedEn } : {}),
        ...(!matchedCategoryId && normalizedParent ? { parentCategoryName: normalizedParent } : {}),
        ...(defaultUnit ? { defaultUnit } : {}),
        ...(variant ? { variant } : {}),
      },
      productName,
    };
  }
}
