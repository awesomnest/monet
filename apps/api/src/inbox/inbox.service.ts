import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { BadRequestException, ConflictException, forwardRef, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { aiConnection, aiCredential, AI_SETTINGS_KEY, readAiSettings } from '../ai/ai-settings.js';
import { suggestionSchema, type ProductSuggestion } from '../ai/product-suggestion.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { AppConfig } from '../config/app-config.js';
import { type InboxItem, type InboxItemType, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { ProductsService } from '../products/products.service.js';
import { normalizeMatchKey, normalizeName, stripSizeTokens } from '../products/item-mappings.service.js';
import { ProductVariantsService } from '../products/product-variants.service.js';
import { ReceiptsService } from '../receipts/receipts.service.js';
import { BulkDismissInboxDto, BulkResolveInboxDto, InboxQueryDto, ResolveInboxDto } from './inbox.dto.js';

// ESM must not emit the circular service class into design:paramtypes before it is initialized.
type Relation<T> = T;

// Filenames from unreadable uploads are visible in the Inbox only.
const forAudit = (item: InboxItem) => item.type === 'UNREADABLE_QR' ? { ...item, payload: null } : item;

const PRODUCT_INBOX_TYPES: InboxItemType[] = ['AI_SUGGESTION', 'UNKNOWN_PRODUCT'];
const ALERT_INBOX_TYPES: InboxItemType[] = [
  'ACCOUNT_REQUIRED',
  'FAILED_IMPORT',
  'UNREADABLE_QR',
  'POSSIBLE_DUPLICATE',
  'RECEIPT_TOTAL_MISMATCH',
  'PRICE_WARNING',
  'UNKNOWN_CATEGORY',
];

const receiptContext = {
  id: true,
  merchantId: true,
  occurredOn: true,
  totalAmount: true,
  duplicateOfReceiptId: true,
  merchant: { select: { name: true } },
} as const;

@Injectable()
export class InboxService {
  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
    private readonly products: ProductsService,
    private readonly variants: ProductVariantsService,
    @Inject(forwardRef(() => ReceiptsService))
    private readonly receipts: Relation<ReceiptsService>,
  ) {}

  async countOpen(actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actorId, db);
      return db.inboxItem.count({ where: { status: 'OPEN', ...await this.access.inboxWhere(read, db) } });
    }, { isolationLevel: 'RepeatableRead' });
  }

  async list(q: InboxQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actorId, db);
      const scope: Prisma.InboxItemWhereInput = { status: q.status, ...await this.access.inboxWhere(read, db) };
      if (q.receiptBatchId) {
        const batch = await db.receiptImportBatch.findFirst({
          where: { id: q.receiptBatchId, importedBy: actorId, ...readableReceipts(read) },
          select: {
            expectedCount: true,
            items: { select: { id: true, status: true, receipt: { select: { id: true } } } },
          },
        });
        if (!batch) throw new NotFoundException();
        const failedFiles = batch.items.filter((item) => !item.receipt && item.status === 'FAILED').map((item) => item.id);
        if (batch.expectedCount === null) {
          scope.OR = [
            { type: 'FAILED_IMPORT', entityId: { in: batch.items.flatMap((item) => item.receipt && item.status === 'FAILED' ? [item.receipt.id] : []) } },
            { type: 'UNREADABLE_QR', entityId: { in: failedFiles } },
          ];
        } else {
          const receipts = batch.items.flatMap((item) => item.receipt ? [item.receipt.id] : []);
          const lines = await db.receiptItem.findMany({ where: { receiptId: { in: receipts } }, select: { id: true } });
          scope.OR = [
            { entityType: 'RECEIPT', entityId: { in: receipts } },
            { entityType: 'RECEIPT_ITEM', entityId: { in: lines.map(({ id }) => id) } },
            { type: 'UNREADABLE_QR', entityId: { in: failedFiles } },
          ];
        }
      }
      if (q.receiptId) {
        const lines = await db.receiptItem.findMany({ where: { receiptId: q.receiptId }, select: { id: true } });
        scope.AND = [{ OR: [
          { entityType: 'RECEIPT', entityId: q.receiptId },
          { entityType: 'RECEIPT_ITEM', entityId: { in: lines.map(({ id }) => id) } },
        ] }];
      }

      const bucketTypes = q.bucket === 'PRODUCTS'
        ? PRODUCT_INBOX_TYPES
        : q.bucket === 'ALERTS'
          ? ALERT_INBOX_TYPES
          : undefined;
      const typeWhere = q.type ?? (bucketTypes ? { in: bucketTypes } : undefined);

      const [items, groups, aiSetting] = await Promise.all([
        db.inboxItem.findMany({
          where: { ...scope, type: typeWhere },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        db.inboxItem.groupBy({ by: ['type'], where: scope, _count: true }),
        db.setting.findUnique({ where: { key: AI_SETTINGS_KEY } }),
      ]);
      const ai = readAiSettings(aiSetting);
      const aiReady = aiConnection(ai, aiCredential(ai, this.config)) !== null;
      const counts = Object.fromEntries(groups.map(({ type, _count }) => [type, _count]));
      const total = q.type
        ? counts[q.type] ?? 0
        : bucketTypes
          ? bucketTypes.reduce((sum, type) => sum + (counts[type] ?? 0), 0)
          : groups.reduce((sum, group) => sum + group._count, 0);
      return {
        items: await this.withContext(items, read, db),
        counts,
        total,
        page: q.page,
        pageSize: q.pageSize,
        totalPages: Math.ceil(total / q.pageSize),
        aiReady,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actorId, db);
      const item = await db.inboxItem.findFirst({ where: { id, ...await this.access.inboxWhere(read, db) } });
      if (!item) throw new NotFoundException('INBOX_ITEM_NOT_FOUND');
      return this.forViewer(item, read, db);
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async priceWarningsForViewer(items: InboxItem[], read: string[], tx: Prisma.TransactionClient) {
    const warnings = items.flatMap((item) => item.type === 'PRICE_WARNING' && item.payload &&
      typeof item.payload === 'object' && !Array.isArray(item.payload) ? [{ id: item.id, payload: item.payload }] : []);
    if (!warnings.length) return new Map<string, Prisma.JsonValue>();
    const histories = new Map(warnings.map(({ id, payload }) => [
      id, Array.isArray(payload.historyReceiptIds)
        ? payload.historyReceiptIds.filter((value): value is string => typeof value === 'string') : null,
    ]));
    const ids = [...new Set([...histories.values()].flatMap((value) => value ?? []))];
    const visible = new Set((await tx.receipt.findMany({
      where: { id: { in: ids }, ...readableReceipts(read) }, select: { id: true },
    })).map(({ id }) => id));
    const legacyProducts = warnings.flatMap(({ id, payload }) =>
      histories.get(id) === null && typeof payload.productId === 'string' ? [payload.productId] : []);
    const hiddenProducts = new Set((await tx.receiptItem.findMany({
      where: { productId: { in: legacyProducts }, receipt: { accountId: { not: null, notIn: read } } },
      distinct: ['productId'], select: { productId: true },
    })).map(({ productId }) => productId));

    return new Map(warnings.map(({ id, payload }) => {
      const history = histories.get(id);
      if (history?.some((receipt) => !visible.has(receipt)) ||
        (history === null && typeof payload.productId === 'string' && hiddenProducts.has(payload.productId))) return [id, null];
      return [id, Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'historyReceiptIds'))];
    }));
  }

  private async forViewer(item: InboxItem, read: string[], tx: Prisma.TransactionClient) {
    if (item.type === 'PRICE_WARNING') {
      const payload = await this.priceWarningsForViewer([item], read, tx);
      return payload.has(item.id) ? { ...item, payload: payload.get(item.id)! } : item;
    }
    if (item.type !== 'POSSIBLE_DUPLICATE') return item;
    const duplicate = await tx.receipt.findUnique({
      where: { id: item.entityId }, select: { duplicateOf: { select: { accountId: true } } },
    });
    return duplicate?.duplicateOf?.accountId && !read.includes(duplicate.duplicateOf.accountId)
      ? { ...item, payload: null } : item;
  }

  /** Create once per type and entity. Failed retries refresh the reason on the same item. */
  async createItem(
    type: InboxItemType,
    entityType: string,
    entityId: string,
    payload: Prisma.InputJsonObject | null,
    tx: Prisma.TransactionClient = this.prisma,
    reopen = false,
  ) {
    const data = { type, entityType, entityId, payload: payload ?? Prisma.DbNull };
    const result = await tx.inboxItem.createMany({ data, skipDuplicates: true });
    if (!result.count && reopen) {
      await tx.inboxItem.update({
        where: { type_entityId: { type, entityId } },
        data: { status: 'OPEN', payload: data.payload, resolvedAt: null, resolvedBy: null },
      });
    }
  }

  async closeOpenItems(
    tx: Prisma.TransactionClient,
    where: Prisma.InboxItemWhereInput,
    actorId: string,
    status: 'RESOLVED' | 'DISMISSED',
  ) {
    const items = await tx.inboxItem.findMany({ where: { ...where, status: 'OPEN' }, orderBy: { id: 'asc' } });
    for (const item of items) await this.finish(item, status, actorId, tx);
  }

  async recordProductClassification(
    id: string,
    revision: string,
    suggestion: ProductSuggestion | null,
    tx: Prisma.TransactionClient,
    retryAfter?: string | null,
  ) {
    const where = { id, status: 'OPEN', type: 'UNKNOWN_PRODUCT' } as const;
    if (!suggestion) {
      const payload = retryAfter
        ? { aiAttemptedRevision: revision, aiRetryAfter: retryAfter }
        : { aiAttemptedRevision: revision };
      await tx.inboxItem.update({ where, data: { payload } });
      return;
    }
    // Give the suggestion its own review ID so a stale request for the manual task cannot approve it.
    const item = await tx.inboxItem.update({
      where,
      data: { status: 'RESOLVED', resolvedAt: new Date() },
      select: { entityId: true },
    });
    await this.createItem('AI_SUGGESTION', 'RECEIPT_ITEM', item.entityId, suggestion, tx);
  }

  async dismiss(id: string, actorId: string) {
    return this.decide(id, null, actorId);
  }

  async resolve(id: string, dto: ResolveInboxDto, actorId: string, minimumConfidence?: number) {
    const item = await this.get(id, actorId);
    if (item.status !== 'OPEN') throw new ConflictException('INBOX_ITEM_ALREADY_CLOSED');
    if (item.type === 'UNREADABLE_QR') return this.resolveUnreadable(id, dto, actorId);
    if (item.type === 'FAILED_IMPORT') {
      // The receipt service closes the Inbox item in the same transaction as a successful retry.
      const receipt = await this.receipts.reprocess(item.entityId, actorId);
      if (receipt.status === 'FAILED') {
        throw new ConflictException({ error: 'RECEIPT_RETRY_FAILED', message: 'The receipt could not be imported', reason: receipt.failureReason });
      }
      return this.get(id, actorId);
    }
    return this.decide(id, dto, actorId, minimumConfidence);
  }

  private async resolveUnreadable(
    id: string,
    { qrPayload, accountId, paymentInstrumentId, payerPersonId, beneficiaryId }: ResolveInboxDto,
    actorId: string,
  ) {
    if (!qrPayload) throw new BadRequestException('QR_PAYLOAD_REQUIRED');
    if (!accountId) throw new BadRequestException('ACCOUNT_ID_REQUIRED');

    // The lookup may wait for a rate-limit slot and then for the configured eKasa timeout.
    return this.prisma.$transaction(async (tx) => {
      await this.lockUnreadableItem(id, tx);
      const { read } = await this.access.scope(actorId, tx);
      const before = await tx.inboxItem.findFirst({ where: { id, ...await this.access.inboxWhere(read, tx) } });
      if (!before) throw new NotFoundException('INBOX_ITEM_NOT_FOUND');
      if (before.status !== 'OPEN') throw new ConflictException('INBOX_ITEM_ALREADY_CLOSED');
      const imported = await this.receipts.importOne(
        {
          qrPayload,
          accountId,
          paymentInstrumentId: paymentInstrumentId ?? undefined,
          payerPersonId: payerPersonId ?? undefined,
          beneficiaryId: beneficiaryId ?? undefined,
        },
        actorId,
      );
      if (imported.status === 'FAILED') {
        throw new UnprocessableEntityException({
          error: 'IMPORT_FAILED', message: 'The receipt could not be read from eKasa', failureReason: imported.failureReason,
        });
      }
      return this.finish(before, 'RESOLVED', actorId, tx);
    }, { timeout: 100_000 });
  }

  private async lockUnreadableItem(id: string, tx: Prisma.TransactionClient) {
    const [item] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM inbox_items WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED
    `;
    if (!item) throw new ConflictException({ error: 'INBOX_DECISION_IN_PROGRESS', message: 'This decision is already in progress' });
  }

  async bulkResolve(dto: BulkResolveInboxDto, actorId: string) {
    if ([dto.ids, dto.decisions, dto.minimumConfidence].filter((value) => value != null).length !== 1) {
      throw new BadRequestException('INBOX_BULK_SELECTION_REQUIRED');
    }
    let decisions = dto.decisions ?? dto.ids?.map((id) => ({ id })) ?? [];
    if (dto.minimumConfidence != null) {
      const threshold = dto.minimumConfidence;
      const write = (await this.access.scope(actorId)).write;
      const items = await this.prisma.inboxItem.findMany({
        where: { type: 'AI_SUGGESTION', status: 'OPEN', ...await this.access.inboxWhere(write) },
        select: { id: true, payload: true },
        orderBy: { id: 'asc' },
      });
      decisions = items.flatMap(({ id, payload }) => {
        const suggestion = suggestionSchema.safeParse(payload);
        return suggestion.success && suggestion.data.confidence >= threshold ? [{ id }] : [];
      });
    }
    if (new Set(decisions.map(({ id }) => id.toLowerCase())).size !== decisions.length) {
      throw new BadRequestException('INBOX_BULK_DUPLICATE_ID');
    }

    const results = [];
    for (const { id, ...decision } of decisions) {
      if (dto.minimumConfidence != null) {
        const current = await this.prisma.inboxItem.findUnique({ where: { id }, select: { status: true } });
        if (current?.status === 'RESOLVED') continue;
      }
      try {
        const item = await this.resolve(id, decision, actorId, dto.minimumConfidence ?? undefined);
        results.push({ id, success: true, item });
      } catch (error) {
        const response = error instanceof HttpException ? error.getResponse() : null;
        const code = response && typeof response === 'object' && 'error' in response ? response.error : undefined;
        const message = error instanceof HttpException ? error.message : 'INTERNAL_ERROR';
        results.push({ id, success: false, error: typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : message });
      }
    }
    return results;
  }

  async bulkDismiss(dto: BulkDismissInboxDto, actorId: string) {
    const results = [];
    for (const id of dto.ids) {
      try {
        const item = await this.dismiss(id, actorId);
        results.push({ id, success: true, item });
      } catch (error) {
        const response = error instanceof HttpException ? error.getResponse() : null;
        const code = response && typeof response === 'object' && 'error' in response ? response.error : undefined;
        const message = error instanceof HttpException ? error.message : 'INTERNAL_ERROR';
        results.push({ id, success: false, error: typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : message });
      }
    }
    return results;
  }

  private async decide(id: string, dto: ResolveInboxDto | null, actorId: string, minimumConfidence?: number) {
    // Another decision or receipt retry can lock the same records. Roll back and retry on a deadlock.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const initial = await tx.inboxItem.findUnique({ where: { id } });
          if (!initial) throw new NotFoundException('INBOX_ITEM_NOT_FOUND');
          const receiptId = await this.parentReceiptId(initial, tx);
          if (receiptId) {
            await this.receipts.lockReceipt(receiptId, tx);
            const receipt = await tx.receipt.findUnique({ where: { id: receiptId }, select: { accountId: true } });
            await this.access.lockAccounts(tx, [receipt?.accountId]);
            this.access.requireWrite(await this.access.scope(actorId, tx), receipt?.accountId);
          }
          if (initial.type === 'UNREADABLE_QR') {
            await this.lockUnreadableItem(id, tx);
            const { write } = await this.access.scope(actorId, tx);
            if (!await tx.inboxItem.count({ where: { id, ...await this.access.inboxWhere(write, tx) } })) {
              throw new NotFoundException('INBOX_ITEM_NOT_FOUND');
            }
          }
          const before = await tx.inboxItem.findUniqueOrThrow({ where: { id } });
          if (before.status !== 'OPEN') throw new ConflictException('INBOX_ITEM_ALREADY_CLOSED');
          if (minimumConfidence !== undefined) {
            const suggestion = suggestionSchema.safeParse(before.payload);
            if (!suggestion.success || suggestion.data.confidence < minimumConfidence) throw new ConflictException('AI_SUGGESTION_CHANGED');
          }

          if (dto === null) {
            if (before.type === 'ACCOUNT_REQUIRED') {
              throw new BadRequestException({ error: 'ACCOUNT_REQUIRED_CANNOT_BE_DISMISSED', message: 'Choose a paying account to close this item' });
            }
            if (before.type === 'FAILED_IMPORT' && receiptId) {
              const receipt = await tx.receipt.findUnique({ where: { id: receiptId }, select: { status: true } });
              if (receipt?.status === 'PROCESSING') throw new ConflictException('RECEIPT_RETRY_IN_PROGRESS');
            }
          }

          const after = await this.finish(before, dto === null ? 'DISMISSED' : 'RESOLVED', actorId, tx);
          if (dto !== null) await this.applyDecision(before, dto, actorId, tx);
          if (dto === null && before.type === 'AI_SUGGESTION' && receiptId) {
            const line = await tx.receiptItem.findUnique({ where: { id: before.entityId } });
            if (line?.kind === 'ITEM' && !line.productId) {
              await this.createItem('UNKNOWN_PRODUCT', 'RECEIPT_ITEM', line.id, null, tx, true);
            }
          }
          if (receiptId) await this.reevaluateReceipt(receiptId, tx, actorId);
          return this.forViewer(after, (await this.access.scope(actorId, tx)).read, tx);
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if ((error.code === 'P2034' || error.meta?.code === '40P01') && attempt < 2) continue;
          if (error.code === 'P2025') throw new ConflictException('INBOX_ITEM_ALREADY_CLOSED');
        }
        throw error;
      }
    }
  }

  private async applyDecision(item: InboxItem, dto: ResolveInboxDto, actorId: string, tx: Prisma.TransactionClient) {
    switch (item.type) {
      case 'UNKNOWN_PRODUCT':
      case 'AI_SUGGESTION':
        await this.resolveMapping(item, dto, actorId, tx);
        return;
      case 'UNKNOWN_CATEGORY':
        if (!dto.categoryId) throw new BadRequestException('CATEGORY_ID_REQUIRED');
        await this.products.assignCategory(item.entityId, dto.categoryId, actorId, tx);
        return;
      case 'ACCOUNT_REQUIRED':
        if (!dto.accountId) throw new BadRequestException('ACCOUNT_ID_REQUIRED');
        await this.receipts.attachAccount(item.entityId, dto.accountId, actorId, tx, dto.beneficiaryId, {
          paymentInstrumentId: dto.paymentInstrumentId,
          payerPersonId: dto.payerPersonId,
        });
        return;
      case 'POSSIBLE_DUPLICATE':
        if (dto.duplicateDecision === 'KEEP_BOTH') await this.receipts.keepDuplicateSeparate(item.entityId, actorId, tx);
        return;
      case 'RECEIPT_TOTAL_MISMATCH':
        if (dto.corrections) await this.receipts.correctLineTotals(item.entityId, dto.corrections, actorId, tx);
        else await this.receipts.acceptReceiptTotal(item.entityId, actorId, tx);
        return;
      case 'PRICE_WARNING':
        return;
      default:
        throw new BadRequestException('UNSUPPORTED_INBOX_ITEM_TYPE');
    }
  }

  private async resolveMapping(item: InboxItem, dto: ResolveInboxDto, actorId: string, tx: Prisma.TransactionClient) {
    const edited = Boolean(dto.productId || dto.newProduct || dto.productVariantId || dto.newVariant);
    const source = item.type === 'AI_SUGGESTION' && !edited ? 'AI' : 'MANUAL';
    let { productId, productVariantId, newProduct, newVariant } = dto;
    if (source === 'AI') {
      const suggestion = suggestionSchema.safeParse(item.payload);
      if (!suggestion.success) throw new BadRequestException('INVALID_AI_SUGGESTION');
      const {
        productName,
        categoryId,
        categoryName,
        categoryNameSk,
        categoryNameEn,
        parentCategoryName,
        defaultUnit,
        variant,
      } = suggestion.data;
      ({ productId, productVariantId } = suggestion.data);
      let resolvedCategoryId = categoryId;
      if (!resolvedCategoryId && (categoryNameSk || categoryNameEn || categoryName)) {
        resolvedCategoryId = await this.categories.findOrCreateFromAi({
          name: categoryName,
          nameSk: categoryNameSk,
          nameEn: categoryNameEn,
          parentName: parentCategoryName,
        }, actorId, tx) ?? undefined;
      }
      if (!productId && productName) newProduct = { name: productName, categoryId: resolvedCategoryId, defaultUnit };
      if (productId && resolvedCategoryId) {
        const existingProduct = await tx.product.findUnique({ where: { id: productId }, select: { categoryId: true } });
        if (existingProduct && !existingProduct.categoryId) {
          await this.products.assignCategory(productId, resolvedCategoryId, actorId, tx);
          await this.closeOpenItems(tx, { type: 'UNKNOWN_CATEGORY', entityId: productId }, actorId, 'RESOLVED');
        }
      }
      newVariant = variant;
    }
    if (Boolean(productId) === Boolean(newProduct) || (productVariantId && newVariant)) {
      throw new BadRequestException('PRODUCT_SELECTION_REQUIRED');
    }
    const product = newProduct ? await this.products.create(newProduct, actorId, tx) : null;
    const selectedId = product?.id ?? productId!;
    const variant = newVariant ? await this.variants.findOrCreate({
      productId: selectedId,
      name: newVariant.name,
      sizeAmount: newVariant.sizeAmount,
      sizeUnit: newVariant.sizeUnit,
      barcode: newVariant.barcode,
    }, actorId, tx) : null;
    await this.receipts.mapReviewedItem(item.entityId, selectedId, variant?.id ?? productVariantId ?? null, source, actorId, tx);
  }

  private async finish(before: InboxItem, status: 'RESOLVED' | 'DISMISSED', actorId: string, tx: Prisma.TransactionClient) {
    const after = await tx.inboxItem.update({
      where: { id: before.id, status: 'OPEN' },
      data: { status, resolvedBy: actorId, resolvedAt: new Date() },
    });
    await this.audit.record({
      actorId, entityType: 'inbox_item', entityId: before.id,
      action: status === 'RESOLVED' ? 'inbox_item.resolve' : 'inbox_item.dismiss', before: forAudit(before), after: forAudit(after),
    }, tx);
    return after;
  }

  async receiptHasOpenItems(receiptId: string, tx: Prisma.TransactionClient) {
    const items = await tx.receiptItem.findMany({ where: { receiptId }, select: { id: true } });
    return (await tx.inboxItem.count({ where: {
      status: 'OPEN',
      OR: [
        { entityType: 'RECEIPT', entityId: receiptId },
        { entityType: 'RECEIPT_ITEM', entityId: { in: items.map(({ id }) => id) } },
      ],
    } })) > 0;
  }

  async reevaluateReceipt(receiptId: string, tx: Prisma.TransactionClient, actorId: string) {
    const receipt = await tx.receipt.findUnique({ where: { id: receiptId }, select: { status: true, accountId: true } });
    if (!receipt || (receipt.status !== 'NEEDS_REVIEW' && receipt.status !== 'PROCESSED')) return;
    const needsReview = !receipt.accountId || await this.receiptHasOpenItems(receiptId, tx);
    const status = needsReview ? 'NEEDS_REVIEW' : 'PROCESSED';
    if (receipt.status !== status) {
      await tx.receipt.update({ where: { id: receiptId }, data: { status } });
      await this.audit.record({ actorId, entityType: 'receipt', entityId: receiptId, action: 'receipt.update_status', before: { status: receipt.status }, after: { status } }, tx);
    }
  }

  private async parentReceiptId(item: InboxItem, tx: Prisma.TransactionClient) {
    if (item.entityType === 'RECEIPT') return item.entityId;
    if (item.entityType === 'RECEIPT_ITEM') {
      const line = await tx.receiptItem.findUnique({ where: { id: item.entityId }, select: { receiptId: true } });
      return line?.receiptId ?? null;
    }
    return null;
  }

  private async withContext(items: InboxItem[], read: string[], db: Prisma.TransactionClient) {
    const entityIds = (type: string) => items.filter((item) => item.entityType === type).map(({ entityId }) => entityId);
    const suggestions = new Map(items.flatMap(({ id, type, payload }) => {
      if (type !== 'AI_SUGGESTION') return [];
      const parsed = suggestionSchema.safeParse(payload);
      return parsed.success ? [[id, parsed.data] as const] : [];
    }));
    const suggestedProductIds = [...suggestions.values()].flatMap(({ productId }) => productId ? [productId] : []);
    const suggestedVariantIds = [...suggestions.values()].flatMap(({ productVariantId }) => productVariantId ? [productVariantId] : []);
    const suggestedCategoryIds = [...suggestions.values()].flatMap(({ categoryId }) => categoryId ? [categoryId] : []);
    const [receipts, lines, products, categories] = await Promise.all([
      db.receipt.findMany({ where: { id: { in: entityIds('RECEIPT') } }, select: receiptContext }),
      db.receiptItem.findMany({
        where: { id: { in: entityIds('RECEIPT_ITEM') } },
        select: { id: true, rawName: true, quantity: true, normalizedUnit: true, totalPrice: true, receipt: { select: receiptContext } },
      }),
      db.product.findMany({
        where: { id: { in: [...entityIds('PRODUCT'), ...suggestedProductIds] } },
        select: {
          id: true,
          name: true,
          categoryId: true,
          category: { select: { nameSk: true, nameEn: true } },
          variants: { where: { id: { in: suggestedVariantIds } }, select: { id: true, name: true } },
        },
      }),
      suggestedCategoryIds.length
        ? db.category.findMany({
            where: { id: { in: suggestedCategoryIds } },
            select: { id: true, nameSk: true, nameEn: true },
          })
        : Promise.resolve([]),
    ]);
    const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
    const receiptById = byId(receipts);
    const originalIds = receipts.flatMap(({ duplicateOfReceiptId }) => duplicateOfReceiptId ? [duplicateOfReceiptId] : []);
    const originals = originalIds.length
      ? byId(await db.receipt.findMany({ where: { id: { in: originalIds }, ...readableReceipts(read) }, select: receiptContext }))
      : new Map<string, (typeof receipts)[number]>();
    const lineById = byId(lines);
    const productById = byId(products);
    const categoryById = byId(categories);
    const warnings = await this.priceWarningsForViewer(items, read, db);
    return items.map((item) => {
      const line = item.entityType === 'RECEIPT_ITEM' ? lineById.get(item.entityId) : undefined;
      const receipt = line?.receipt ?? receiptById.get(item.entityId);
      const details = receipt?.duplicateOfReceiptId ? originals.get(receipt.duplicateOfReceiptId) : receipt;
      const product = item.entityType === 'PRODUCT' ? productById.get(item.entityId) : undefined;
      const suggestion = suggestions.get(item.id);
      const suggestedProduct = suggestion?.productId ? productById.get(suggestion.productId) : undefined;
      const suggestedCategory = suggestion?.categoryId ? categoryById.get(suggestion.categoryId) : undefined;
      const categorySk = suggestedCategory?.nameSk ?? suggestedProduct?.category?.nameSk
        ?? suggestion?.categoryNameSk ?? suggestion?.categoryName ?? null;
      const categoryEn = suggestedCategory?.nameEn ?? suggestedProduct?.category?.nameEn
        ?? suggestion?.categoryNameEn ?? suggestion?.categoryName ?? null;
      const normalizedGroupKey = line?.rawName
        ? normalizeMatchKey(stripSizeTokens(line.rawName)) || normalizeName(line.rawName)
        : null;
      return { ...item,
        ...(receipt?.duplicateOfReceiptId && !details ? { payload: null } : {}),
        ...(warnings.has(item.id) ? { payload: warnings.get(item.id)! } : {}), context: {
        name: line?.rawName ?? product?.name ?? null,
        receiptId: receipt?.id ?? null,
        originalReceiptId: details ? receipt?.duplicateOfReceiptId ?? null : null,
        merchantId: details?.merchantId ?? null,
        merchantName: details?.merchant?.name ?? null,
        occurredOn: details?.occurredOn?.toISOString().slice(0, 10) ?? null,
        totalAmount: details?.totalAmount?.toFixed(2) ?? null,
        lineQuantity: line?.quantity ? line.quantity.toFixed() : null,
        lineUnit: line?.normalizedUnit ?? null,
        lineTotalPrice: line?.totalPrice ? line.totalPrice.toFixed(2) : null,
        normalizedGroupKey,
        suggestedProductName: suggestion?.productId ? suggestedProduct?.name ?? null : suggestion?.productName ?? null,
        suggestedVariantName: suggestedProduct?.variants.find(({ id }) => id === suggestion?.productVariantId)?.name ?? suggestion?.variant?.name ?? null,
        suggestedCategoryNameSk: categorySk,
        suggestedCategoryNameEn: categoryEn,
        suggestedConfidence: suggestion?.confidence ?? null,
      } };
    });
  }
}
