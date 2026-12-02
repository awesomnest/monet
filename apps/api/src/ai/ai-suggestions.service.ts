import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { Prisma } from '../generated/prisma/client.js';
import { InboxService } from '../inbox/inbox.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { normalizeName } from '../products/item-mappings.service.js';
import { ReceiptsService } from '../receipts/receipts.service.js';
import { sizeFromName } from '../receipts/units.js';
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
};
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
      const key = `${normalizeName(item.merchantName ?? '')}\0${normalizeName(item.rawName)}`;
      const list = groups.get(key);
      if (list) list.push(item);
      else groups.set(key, [item]);
    }
    const grouped = [...groups.values()];
    const promptCategories = await this.promptCategories();

    for (let offset = 0; offset < grouped.length; offset += active.batchSize) {
      const chunk = grouped.slice(offset, offset + active.batchSize);
      const localHits = await this.localSuggestionsForChunk(chunk);
      const needsAi: { group: ClassificationInput[] }[] = [];

      for (const group of chunk) {
        const key = `${group[0]!.merchantId ?? ''}\0${normalizeName(group[0]!.rawName)}`;
        const local = localHits.get(key);
        if (local) {
          for (const item of group) {
            await this.completeSuggestion(item.id, revision, item, local, null);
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
        classifications = await classifyProductsBatch(active.connection, uniqueInputs, signal, promptCategories);
        if (signal.aborted) throw new AiProviderError('AI_TIMEOUT');
      } catch (error) {
        if (error instanceof AiProviderError && (!retry || !error.retryable || error.rateLimited)) {
          const retryAfter = error.retryable && active.retryIntervalMinutes > 0
            ? new Date(Date.now() + active.retryIntervalMinutes * 60_000).toISOString()
            : null;
          const remainingGroups = [...needsAi.map(({ group }) => group), ...grouped.slice(offset + active.batchSize)];
          for (const group of remainingGroups) {
            for (const item of group) {
              await this.complete(item.id, revision, item, null, retryAfter);
            }
          }
        }
        throw error;
      }
      for (const [index, { group }] of needsAi.entries()) {
        const classification = classifications[index] ?? null;
        for (const item of group) {
          await this.complete(item.id, revision, item, classification, null);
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
    return rows.map((row) => ({
      nameSk: row.nameSk,
      nameEn: row.nameEn,
      parentName: row.parentId ? (byId.get(row.parentId)?.nameSk ?? null) : null,
    }));
  }

  private async localSuggestionsForChunk(
    chunk: ClassificationInput[][],
  ): Promise<Map<string, ProductSuggestion>> {
    const resolved = new Map<string, ProductSuggestion>();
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
        ? new Set((await this.prisma.product.findMany({
            where: { id: { in: [...productIds] }, isActive: true },
            select: { id: true },
          })).map((product) => product.id))
        : new Set<string>();
      for (const [key, suggestion] of candidates) {
        if (!suggestion.productId || activeProducts.has(suggestion.productId)) {
          resolved.set(key, suggestion);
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
        confidence: 1,
        productId: product.id,
        ...(matchedVariants.length === 1 ? { productVariantId: matchedVariants[0]!.id } : {}),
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
        merchant.name AS "merchantName", receipt.id AS "receiptId"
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

  private async completeSuggestion(
    id: string,
    revision: string,
    input: ClassificationInput,
    suggestion: ProductSuggestion,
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
      await this.inbox.recordProductClassification(id, revision, suggestion, tx, retryAfter);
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
        : { confidence, productId: product.id };
    }

    const candidateNames = [...new Set(
      [categoryName, categoryNameSk, categoryNameEn]
        .filter((value): value is string => Boolean(value?.trim()))
        .map((value) => value.trim()),
    )];
    const categories = candidateNames.length
      ? await tx.category.findMany({
          where: {
            deletedAt: null,
            OR: candidateNames.flatMap((candidate) => [
              { nameSk: { equals: candidate, mode: 'insensitive' as const } },
              { nameEn: { equals: candidate, mode: 'insensitive' as const } },
            ]),
          },
          select: { id: true, nameSk: true },
          take: 2,
        })
      : [];
    const [category] = categories;
    const matchedCategoryId = categories.length === 1 && category ? category.id : undefined;
    const displayCategoryName = categoryName ?? categoryNameSk ?? categoryNameEn ?? undefined;
    return {
      confidence,
      productName,
      ...(matchedCategoryId ? { categoryId: matchedCategoryId } : {}),
      ...(displayCategoryName ? { categoryName: displayCategoryName } : {}),
      ...(!matchedCategoryId && categoryNameSk ? { categoryNameSk } : {}),
      ...(!matchedCategoryId && categoryNameEn ? { categoryNameEn } : {}),
      ...(!matchedCategoryId && parentCategoryName ? { parentCategoryName } : {}),
      ...(defaultUnit ? { defaultUnit } : {}),
      ...(variant ? { variant } : {}),
    };
  }
}
