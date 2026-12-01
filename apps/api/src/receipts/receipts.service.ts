import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnsupportedMediaTypeException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { PaymentInstrumentsService } from '../accounts/payment-instruments.service.js';
import { AuditService } from '../audit/audit.service.js';
import { eventAssignmentView, eventReference, EventsService } from '../events/events.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { FailureReason, NormalizedUnit, ReceiptBatchItemStatus } from '../generated/prisma/enums.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { TagsService } from '../tags/tags.service.js';
import { transactionView } from '../transactions/transactions.service.js';
import { toMoneyString } from '../transactions/money.js';
import { EkasaBatchPaused, EkasaError, EkasaClient } from './ekasa.client.js';
import { EkasaParseError, type ParsedReceipt, parseEkasaResponse, type ReviewReason } from './ekasa-parser.js';
import { ImageQrError, readReceiptUidFromImage, sanitizeFileName } from './image-qr.js';
import { extractReceiptUid, QrError } from './qr.js';
import {
  type AllocateProportionalDiscountDto,
  type ImportReceiptDto,
  type ImportReceiptImageDto,
  type ReceiptQueryDto,
  type ReceiptPaymentDto,
  type SetDiscountAllocationsDto,
  UpdateReceiptItemDto,
} from './receipts.dto.js';
import { normalizePrice } from './units.js';
import { normalizeName } from '../products/item-mappings.service.js';
import { InboxService } from '../inbox/inbox.service.js';
import type { ReceiptLineCorrectionDto } from '../inbox/inbox.dto.js';
import { PRICE_WARNING_SETTINGS_KEY, priceWarningSettingsView, type PriceWarningSettings } from '../settings/price-warning-settings.js';
import { reconcileReceiptWithShoppingLists } from '../shopping/shopping-reconcile.js';
import { effectiveLineTotal, priceLineFields } from './price-observation.js';
import { detectPriceWarning } from './price-warnings.js';
import {
  allocateProportionally,
  detectInlineDiscountTarget,
  isTrailingLumpSumDiscount,
  validateManualAllocations,
  type ReceiptDiscountLineInput,
} from './discount-allocation.js';

type ReceiptRow = Prisma.ReceiptGetPayload<{ include: { transaction: { select: { id: true } } } }> & {
  merchant?: { name: string } | null;
  paymentInstrument?: { label: string } | null;
  payer?: { name: string } | null;
};
type ItemRow = Prisma.ReceiptItemGetPayload<{ include: typeof eventReference }>;
type ProcessingReceipt = Pick<ReceiptRow, 'id' | 'uid' | 'updatedAt' | 'batchItemId'>;
type RecoveryOptions = { signal: AbortSignal; retry: boolean; batch?: boolean };
/** Batch jobs and children report an existing failed receipt as a duplicate. */
type ImportOptions = { retryFailed?: boolean; batchItemId?: string; idempotencyKey?: string };

/** `rawJson` is personal data and never leaves the API through the receipt view. */
export const receiptView = (r: ReceiptRow) => ({
  id: r.id,
  status: r.status,
  failureReason: r.failureReason,
  duplicateOfReceiptId: r.duplicateOfReceiptId,
  accountId: r.accountId,
  paymentInstrumentId: r.paymentInstrumentId,
  paymentInstrumentLabel: r.paymentInstrument?.label ?? null,
  payerPersonId: r.payerPersonId,
  payerName: r.payer?.name ?? null,
  affectsBalance: r.affectsBalance,
  beneficiaryId: r.beneficiaryId,
  merchantId: r.merchantId,
  merchantName: r.merchant?.name ?? null,
  locationId: r.locationId,
  transactionId: r.transaction?.id ?? null,
  issuedAt: r.issuedAt ? r.issuedAt.toISOString() : null,
  occurredOn: r.occurredOn ? r.occurredOn.toISOString().slice(0, 10) : null,
  totalAmount: r.totalAmount ? toMoneyString(r.totalAmount) : null,
  currency: r.currency,
  receiptType: r.receiptType,
  reviewReasons: r.reviewReasons,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const itemView = (i: ItemRow) => ({
  id: i.id,
  position: i.position,
  rawName: i.rawName,
  itemType: i.itemType,
  kind: i.kind,
  quantity: i.quantity.toFixed(3),
  totalPrice: toMoneyString(i.totalPrice),
  reviewedTotalPrice: i.reviewedTotalPrice ? toMoneyString(i.reviewedTotalPrice) : null,
  unitPrice: i.unitPrice ? i.unitPrice.toFixed(4) : null,
  vatRate: i.vatRate ? i.vatRate.toFixed(2) : null,
  normalizedUnit: i.normalizedUnit,
  normalizedUnitPrice: i.normalizedUnitPrice ? i.normalizedUnitPrice.toFixed(4) : null,
  productId: i.productId,
  productVariantId: i.productVariantId,
  mappingSource: i.mappingSource,
  beneficiaryId: i.beneficiaryId,
  ...eventAssignmentView(i),
  updatedAt: i.updatedAt.toISOString(),
});

const WITH_TX = {
  transaction: { select: { id: true } },
  paymentInstrument: { select: { label: true } },
  payer: { select: { name: true } },
} as const;
const WITH_TX_MERCHANT = { ...WITH_TX, merchant: { select: { name: true } } } as const;
const RECEIPT_ACCOUNT_TYPES = ['BANK', 'CASH', 'SAVINGS', 'CREDIT_CARD'] as const;
const isReceiptAccountType = (type: string): boolean =>
  (RECEIPT_ACCOUNT_TYPES as readonly string[]).includes(type);
const lower = (s: string | null) => (s ?? '').trim().toLowerCase();

// Circular dependency with InboxService: see note in inbox.service.ts.
type Relation<T> = T;

@Injectable()
export class ReceiptsService {
  private readonly logger = new Logger('Receipts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccountAccessService,
    private readonly paymentInstruments: PaymentInstrumentsService,
    private readonly ekasa: EkasaClient,
    @Inject(forwardRef(() => InboxService))
    private readonly inbox: Relation<InboxService>,
    private readonly events: EventsService,
    private readonly tags: TagsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async list(q: ReceiptQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const read = (await this.access.scope(actorId, db)).read;
      const merchant = q.merchant?.trim();
      const where: Prisma.ReceiptWhereInput = {
        ...readableReceipts(read),
        ...(q.status ? { status: q.status } : {}),
        ...(q.unbooked === true ? { transaction: { is: null } } : q.unbooked === false ? { transaction: { isNot: null } } : {}),
        ...(merchant ? { merchant: { name: { contains: merchant, mode: 'insensitive' } } } : {}),
        ...(q.from || q.to
          ? {
              occurredOn: {
                ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}),
                ...(q.to ? { lte: new Date(`${q.to}T00:00:00.000Z`) } : {}),
              },
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        db.receipt.findMany({
          where,
          include: WITH_TX_MERCHANT,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        db.receipt.count({ where }),
      ]);
      return { page: q.page, pageSize: q.pageSize, total, items: await this.redactDuplicates(rows.map(receiptView), read, db) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const read = (await this.access.scope(actorId, db)).read;
      const row = await db.receipt.findUnique({
        where: { id, ...readableReceipts(read) },
        include: {
          ...WITH_TX_MERCHANT,
          location: { select: { street: true, number: true, municipality: true, postalCode: true } },
          items: {
            orderBy: { position: 'asc' },
            include: {
              ...eventReference,
              product: { select: { name: true } },
              productVariant: { select: { name: true } },
              givenDiscounts: {
                orderBy: { createdAt: 'asc' },
                select: { id: true, targetItemId: true, amount: true, source: true },
              },
              receivedDiscounts: {
                orderBy: { createdAt: 'asc' },
                select: { id: true, discountItemId: true, amount: true, source: true },
              },
            },
          },
        },
      });
      if (!row) throw new NotFoundException();
      const ids = row.items.map(({ id }) => id);
      const [tags, pending] = await Promise.all([
        this.tags.forTargets(db, 'RECEIPT_ITEM', ids),
        this.openProductDecisions(ids, db),
      ]);
      const discountInputs: ReceiptDiscountLineInput[] = row.items.map((item) => ({
        id: item.id,
        position: item.position,
        rawName: item.rawName,
        kind: item.kind,
        effectiveTotal: new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString()),
      }));
      return {
        ...(await this.redactDuplicates([receiptView(row)], read, db))[0]!,
        location: row.location,
        items: row.items.map((item, idx) => {
          const gross = new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString());
          const receivedTotal = item.receivedDiscounts.reduce((sum, d) => sum.plus(d.amount.toString()), new Decimal(0));
          const givenTotal = item.givenDiscounts.reduce((sum, d) => sum.plus(d.amount.toString()), new Decimal(0));
          const net = item.kind === 'DISCOUNT' ? gross.plus(givenTotal) : gross.minus(receivedTotal);
          const unallocated = item.kind === 'DISCOUNT' && gross.lt(0)
            ? Decimal.max(0, gross.abs().minus(givenTotal))
            : new Decimal(0);
          return {
            ...itemView(item),
            netTotalPrice: net.toFixed(2),
            allocatedDiscountTotal: receivedTotal.gt(0) ? receivedTotal.toFixed(2) : null,
            allocatedOutTotal: givenTotal.gt(0) ? givenTotal.toFixed(2) : null,
            unallocatedDiscountTotal: item.kind === 'DISCOUNT' ? unallocated.toFixed(2) : null,
            isTrailingLumpSum: item.kind === 'DISCOUNT' ? isTrailingLumpSumDiscount(discountInputs[idx]!, discountInputs) : false,
            discountAllocations: item.givenDiscounts.map((d) => ({
              id: d.id,
              targetItemId: d.targetItemId,
              amount: toMoneyString(d.amount),
              source: d.source,
            })),
            receivedDiscounts: item.receivedDiscounts.map((d) => ({
              id: d.id,
              discountItemId: d.discountItemId,
              amount: toMoneyString(d.amount),
              source: d.source,
            })),
            tags: tags.get(item.id) ?? [],
            classificationOpen: pending.has(item.id),
            productName: item.product?.name ?? null,
            variantName: item.productVariant?.name ?? null,
          };
        }),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async redactDuplicates<T extends { duplicateOfReceiptId: string | null }>(rows: T[], read: string[], db: Prisma.TransactionClient) {
    const ids = rows.flatMap(({ duplicateOfReceiptId }) => duplicateOfReceiptId ? [duplicateOfReceiptId] : []);
    if (!ids.length) return rows;
    const visible = await db.receipt.findMany({ where: { id: { in: ids }, ...readableReceipts(read) }, select: { id: true } });
    const allowed = new Set(visible.map(({ id }) => id));
    return rows.map((row) => ({
      ...row, duplicateOfReceiptId: row.duplicateOfReceiptId && allowed.has(row.duplicateOfReceiptId) ? row.duplicateOfReceiptId : null,
    }));
  }

  /** Whether eKasa lookups are paused (circuit breaker or daily cap), for the screens. */
  lookupStatus() {
    return this.ekasa.status();
  }

  private async findByIdempotencyKey(actorId: string, idempotencyKey?: string) {
    if (!idempotencyKey) return null;
    const found = await this.prisma.receipt.findUnique({
      where: { importedBy_idempotencyKey: { importedBy: actorId, idempotencyKey } },
      include: WITH_TX_MERCHANT,
    });
    if (!found) return null;
    if (found.status === 'DUPLICATE') {
      const read = (await this.access.scope(actorId)).read;
      return (await this.redactDuplicates([receiptView(found)], read, this.prisma))[0]!;
    }
    return receiptView(found);
  }

  /** Imports one canonical receipt per UID. Later uploads require an explicit duplicate decision. */
  async importOne(dto: ImportReceiptDto, actorId: string, options: ImportOptions = {}) {
    let uid: string;
    try {
      uid = extractReceiptUid(dto.qrPayload);
    } catch (e) {
      if (e instanceof QrError) {
        throw new BadRequestException({ error: e.reason, message: 'This is not a receipt QR code' });
      }
      throw e;
    }

    const replayed = await this.findByIdempotencyKey(actorId, options.idempotencyKey);
    if (replayed) return replayed;

    await this.validateImportOptions(dto, actorId);
    const prepared = await this.prepareImport(uid, dto, actorId, options);
    if (prepared.replayed) {
      const replayView = await this.findByIdempotencyKey(actorId, options.idempotencyKey);
      if (replayView) return replayView;
    }
    const { receipt } = prepared;
    if (receipt.status === 'DUPLICATE') {
      const read = (await this.access.scope(actorId)).read;
      return (await this.redactDuplicates([receiptView({ ...receipt, transaction: null })], read, this.prisma))[0]!;
    }
    return this.fetchAndApply(receipt, actorId);
  }

  async importBatchItem(
    itemId: string, uid: string, payment: ImportReceiptImageDto, actorId: string, options: RecoveryOptions,
  ): Promise<FailureReason | null> {
    const { receipt } = await this.prepareImport(uid, payment, actorId, { batchItemId: itemId, retryFailed: false });
    if (receipt.status !== 'PROCESSING' && receipt.status !== 'NEW') return null;
    const result = await this.fetchAndApply(receipt, actorId, receipt.rawJson, { ...options, batch: true });
    return result.failureReason;
  }

  async failBatchItem(batchItemId: string): Promise<void> {
    const receipt = await this.prisma.receipt.findUnique({ where: { batchItemId } });
    if (receipt?.status === 'NEW' || receipt?.status === 'PROCESSING') {
      await this.markFailed(receipt, 'UNKNOWN_ERROR', null, receipt.importedBy);
    } else if (!receipt) {
      await this.finishBatchItem(this.prisma, batchItemId, 'FAILED', 'UNKNOWN_ERROR');
    }
  }

  private async prepareImport(uid: string, dto: ImportReceiptImageDto, actorId: string, options: ImportOptions) {
    const { batchItemId, idempotencyKey } = options;
    if (batchItemId) {
      const prepared = await this.prisma.receipt.findUnique({ where: { batchItemId } });
      if (prepared) return { receipt: prepared, replayed: false };
    }
    const canonical = { uid, status: { not: 'DUPLICATE' }, confirmedSeparate: false } as const;
    const existing = await this.prisma.receipt.findFirst({ where: canonical });
    if (existing && (existing.status !== 'FAILED' || options.retryFailed === false)) {
      return { receipt: await this.recordDuplicate(existing.id, uid, dto, actorId, batchItemId, idempotencyKey), replayed: false };
    }

    if (existing?.accountId && !(await this.access.scope(actorId)).write.includes(existing.accountId)) {
      return { receipt: await this.recordDuplicate(existing.id, uid, dto, actorId, batchItemId, idempotencyKey), replayed: false };
    }
    if (existing) {
      // A failed attempt is retried on the same row, so the receipt keeps one history.
      const accountId = dto.accountId?.toLowerCase() ?? existing.accountId;
      const paymentInstrumentId = dto.paymentInstrumentId !== undefined
        ? dto.paymentInstrumentId.toLowerCase()
        : (accountId === existing.accountId ? existing.paymentInstrumentId : null);
      const payerPersonId = dto.payerPersonId !== undefined ? dto.payerPersonId.toLowerCase() : existing.payerPersonId;
      const claimed = await this.claimProcessing(existing, {
        accountId,
        paymentInstrumentId,
        payerPersonId,
        beneficiaryId: dto.beneficiaryId?.toLowerCase() ?? existing.beneficiaryId,
        affectsBalance: dto.affectsBalance ?? existing.affectsBalance,
      });
      return {
        receipt: claimed ?? await this.recordDuplicate(existing.id, uid, dto, actorId, undefined, idempotencyKey),
        replayed: false,
      };
    }
    try {
      const receipt = await this.prisma.receipt.create({
        data: {
          uid,
          status: 'PROCESSING',
          accountId: dto.accountId?.toLowerCase() ?? null,
          paymentInstrumentId: dto.paymentInstrumentId?.toLowerCase() ?? null,
          payerPersonId: dto.payerPersonId?.toLowerCase() ?? null,
          beneficiaryId: dto.beneficiaryId?.toLowerCase() ?? null,
          shoppingListId: dto.shoppingListId?.toLowerCase() ?? null,
          affectsBalance: dto.affectsBalance,
          importedBy: actorId,
          idempotencyKey: idempotencyKey ?? null,
          batchItemId,
        },
      });
      return { receipt, replayed: false };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        if (idempotencyKey) {
          const sameKey = await this.prisma.receipt.findUnique({
            where: { importedBy_idempotencyKey: { importedBy: actorId, idempotencyKey } },
          });
          if (sameKey) return { receipt: sameKey, replayed: true };
        }
        if (batchItemId) {
          const prepared = await this.prisma.receipt.findUnique({ where: { batchItemId } });
          if (prepared) return { receipt: prepared, replayed: false };
        }
        // Two requests for the same uid raced. The loser is a duplicate of the winner.
        const winner = await this.prisma.receipt.findFirst({ where: canonical });
        if (winner) {
          return { receipt: await this.recordDuplicate(winner.id, uid, dto, actorId, batchItemId, idempotencyKey), replayed: false };
        }
      }
      throw e;
    }
  }

  /**
   * Imports a receipt from a photo of its QR code. The image is read in memory and dropped. When no
   * receipt code can be read, only the file name is kept, in an UNREADABLE_QR Inbox item (no receipt row).
   */
  async importImage(file: { buffer?: Buffer; originalname: string }, dto: Omit<ImportReceiptDto, 'qrPayload'>, actorId: string, options: ImportOptions = {}) {
    let decoded: Promise<string>;
    try {
      const replayed = await this.findByIdempotencyKey(actorId, options.idempotencyKey);
      if (replayed) return replayed;
      await this.validateImportOptions(dto, actorId);
      if (!file.buffer) throw new BadRequestException({ error: 'FILE_REQUIRED', message: 'Send the photo in the "file" field' });
      decoded = readReceiptUidFromImage(file.buffer);
    } finally {
      // Only the decoder needs the buffer. Release the request's reference before handling the result.
      delete file.buffer;
    }

    let uid: string;
    try {
      uid = await decoded;
    } catch (e) {
      if (!(e instanceof ImageQrError)) throw e;
      if (e.reason === 'UNSUPPORTED_IMAGE_TYPE') {
        throw new UnsupportedMediaTypeException({ error: e.reason, message: 'Send a JPEG, PNG or HEIC photo' });
      }
      const uploadId = randomUUID();
      await this.inbox.createItem('UNREADABLE_QR', 'UPLOAD_FILE', uploadId, {
        fileName: sanitizeFileName(file.originalname),
        reason: e.reason,
        uploadedBy: actorId,
      });
      void this.notifications?.notify({
        kind: 'RECEIPT_ATTENTION',
        url: '/inbox',
        dedupeKey: `unreadable-qr:${uploadId}`,
        accountId: dto.accountId ?? null,
        params: { reason: e.reason },
      });
      throw new BadRequestException({ error: e.reason, message: 'No receipt QR code could be read from this photo' });
    }
    return this.importOne({ ...dto, qrPayload: uid }, actorId, options);
  }

  /** Retries a FAILED receipt, or re-reads a NEEDS_REVIEW one from its stored JSON. No second transaction. */
  async reprocess(id: string, actorId: string) {
    const receipt = await this.prisma.receipt.findUnique({ where: { id } });
    if (!receipt) throw new NotFoundException();
    this.access.requireWrite(await this.access.scope(actorId), receipt.accountId);
    if (receipt.status !== 'FAILED' && receipt.status !== 'NEEDS_REVIEW') throw new ConflictException();

    const claimed = await this.claimProcessing(receipt);
    if (!claimed) throw new ConflictException();
    return this.fetchAndApply(claimed, actorId, receipt.status === 'NEEDS_REVIEW' ? receipt.rawJson : undefined);
  }

  async recoverStuck(id: string, updatedAt: Date, options: RecoveryOptions): Promise<FailureReason | null> {
    const receipt = await this.prisma.receipt.findFirst({
      where: { id, updatedAt, status: { in: ['NEW', 'PROCESSING'] } },
    });
    if (!receipt) return null;
    try {
      const result = await this.fetchAndApply(receipt, receipt.importedBy, receipt.rawJson, options);
      return result.failureReason;
    } catch (error) {
      // Another attempt applied this generation while we were looking it up.
      if (error instanceof ConflictException) return null;
      throw error;
    }
  }

  private async claimProcessing(
    receipt: Pick<ReceiptRow, 'id' | 'status' | 'updatedAt'>,
    payment?: Pick<ReceiptRow, 'accountId' | 'paymentInstrumentId' | 'payerPersonId' | 'beneficiaryId' | 'affectsBalance'>,
  ) {
    const [claimed] = await this.prisma.receipt.updateManyAndReturn({
      where: { id: receipt.id, updatedAt: receipt.updatedAt, status: receipt.status },
      data: {
        ...payment,
        status: 'PROCESSING',
        failureReason: null,
        updatedAt: new Date(Math.max(Date.now(), receipt.updatedAt.getTime() + 1)),
      },
    });
    return claimed;
  }

  async validateImportOptions(
    dto: ImportReceiptImageDto,
    actorId: string,
    tx: Prisma.TransactionClient = this.prisma,
    before?: { accountId: string | null; paymentInstrumentId: string | null; payerPersonId: string | null },
  ): Promise<void> {
    const accountId = dto.accountId?.toLowerCase() ?? null;
    if (accountId) {
      this.access.requireWrite(await this.access.scope(actorId, tx), accountId);
      const account = await tx.account.findUnique({ where: { id: accountId } });
      if (!account || (account.archivedAt && account.id !== before?.accountId)) throw new NotFoundException();
      // Receipts are in EUR and cannot be booked to investment or loan accounts (MVP3 decision 3).
      if (account.currency !== 'EUR' || !isReceiptAccountType(account.type)) {
        throw new BadRequestException({ error: 'INVALID_EUR_ACCOUNT', message: 'Choose an active EUR spending account' });
      }
    }
    if (dto.paymentInstrumentId !== undefined) {
      await this.paymentInstruments.assignment(tx, 'EXPENSE', accountId, dto.paymentInstrumentId, before);
    }
    if (dto.payerPersonId !== undefined) {
      await this.paymentInstruments.payerAssignment(tx, 'EXPENSE', dto.payerPersonId, before);
    }
    if (dto.beneficiaryId && !(await tx.person.findFirst({ where: { id: dto.beneficiaryId, isActive: true } }))) {
      throw new BadRequestException({ error: 'INVALID_BENEFICIARY', message: 'Choose an active person' });
    }
    if (dto.shoppingListId && !(await tx.shoppingList.findUnique({ where: { id: dto.shoppingListId } }))) {
      throw new BadRequestException({ error: 'INVALID_SHOPPING_LIST', message: 'Choose an existing shopping list' });
    }
  }

  private async recordDuplicate(
    originalId: string, uid: string, dto: ImportReceiptImageDto, actorId: string, batchItemId?: string, idempotencyKey?: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.receipt.create({
          data: {
            uid,
            status: 'DUPLICATE',
            duplicateOfReceiptId: originalId,
            accountId: dto.accountId?.toLowerCase() ?? null,
            paymentInstrumentId: dto.paymentInstrumentId?.toLowerCase() ?? null,
            payerPersonId: dto.payerPersonId?.toLowerCase() ?? null,
            beneficiaryId: dto.beneficiaryId?.toLowerCase() ?? null,
            affectsBalance: dto.affectsBalance,
            importedBy: actorId,
            idempotencyKey: idempotencyKey ?? null,
            batchItemId,
          },
          include: WITH_TX,
        });
        await this.inbox.createItem('POSSIBLE_DUPLICATE', 'RECEIPT', created.id, { originalReceiptId: originalId }, tx);
        await this.audit.record(
          { actorId, entityType: 'receipt', entityId: created.id, action: 'receipt.duplicate', after: receiptView(created) },
          tx,
        );
        await this.finishBatchItem(tx, batchItemId, 'DUPLICATE');
        return created;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && idempotencyKey) {
        const sameKey = await this.prisma.receipt.findUnique({
          where: { importedBy_idempotencyKey: { importedBy: actorId, idempotencyKey } },
          include: WITH_TX,
        });
        if (sameKey) return sameKey;
      }
      throw e;
    }
  }

  /** Synchronous imports record failures immediately. Queued imports retry transient lookups. */
  private async fetchAndApply(
    receipt: ProcessingReceipt, actorId: string, storedJson?: unknown, recovery?: RecoveryOptions,
  ) {
    let body: unknown = storedJson ?? null;
    let failure: FailureReason | null = null;

    if (body === null || body === undefined) {
      try {
        body = await this.ekasa.fetchReceipt(receipt.uid, recovery?.signal, recovery?.batch);
      } catch (e) {
        if (e instanceof EkasaBatchPaused) throw e;
        failure = e instanceof EkasaError ? e.reason : 'UNKNOWN_ERROR';
        if (!(e instanceof EkasaError)) this.logger.error('Unexpected error while fetching a receipt');
      }
    }

    let parsed: ParsedReceipt | null = null;
    if (!failure) {
      try {
        parsed = parseEkasaResponse(body);
        if (!parsed) failure = 'FS_NOT_FOUND';
        else if (parsed.uid !== receipt.uid) failure = 'JSON_PARSE_ERROR';
      } catch (e) {
        failure = e instanceof EkasaParseError ? 'JSON_PARSE_ERROR' : 'UNKNOWN_ERROR';
      }
    }

    if (failure || !parsed) {
      const reason = failure ?? 'UNKNOWN_ERROR';
      if (recovery?.retry && (reason === 'FS_TIMEOUT' || reason === 'FS_UNAVAILABLE')) throw new Error(reason);
      return this.markFailed(receipt, reason, reason === 'JSON_PARSE_ERROR' ? body : undefined, actorId);
    }

    try {
      return await this.apply(receipt, parsed, body, actorId, recovery?.signal);
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      this.logger.error('Saving a receipt failed');
      if (recovery?.retry) throw new Error('UNKNOWN_ERROR');
      return this.markFailed(receipt, 'UNKNOWN_ERROR', undefined, actorId);
    }
  }

  /** Only the current processing generation may change receipt data and write its audit rows. */
  private async lockProcessing(tx: Prisma.TransactionClient, receipt: ProcessingReceipt): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM receipts
      WHERE id = ${receipt.id}::uuid AND updated_at = ${receipt.updatedAt} AND status IN ('NEW', 'PROCESSING')
      FOR UPDATE
    `;
    if (!rows.length) throw new ConflictException();
  }

  private async finishBatchItem(
    tx: Prisma.TransactionClient,
    id: string | null | undefined,
    status: ReceiptBatchItemStatus,
    failureReason: FailureReason | null = null,
  ): Promise<void> {
    if (!id) return;
    await tx.receiptImportBatchItem.updateMany({
      where: { id, status: 'QUEUED' },
      data: { status, failureReason, uid: null, pauseReason: null, resumeAt: null },
    });
  }

  private async markFailed(receipt: ProcessingReceipt, reason: FailureReason, rawJson: unknown, actorId: string) {
    const receiptId = receipt.id;
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lockProcessing(tx, receipt);
      const updated = await tx.receipt.update({
        where: { id: receiptId },
        data: {
          status: 'FAILED',
          failureReason: reason,
          attempts: { increment: 1 },
          ...(rawJson !== undefined && rawJson !== null ? { rawJson: rawJson as Prisma.InputJsonValue } : {}),
        },
        include: WITH_TX,
      });
      await this.audit.record(
        { actorId, entityType: 'receipt', entityId: receiptId, action: 'receipt.failed', after: receiptView(updated) },
        tx,
      );
      // Automatically generate a FAILED_IMPORT inbox item
      await this.inbox.createItem('FAILED_IMPORT', 'RECEIPT', receiptId, { reason }, tx, true);
      await this.finishBatchItem(tx, receipt.batchItemId, 'FAILED', reason);

      return updated;
    });
    void this.notifications?.notify({
      kind: 'RECEIPT_ATTENTION',
      url: '/inbox',
      dedupeKey: `failed-import:${receiptId}:${row.attempts}`,
      accountId: row.accountId,
      params: { reason },
    });
    return receiptView(row);
  }

  private async apply(
    processing: ProcessingReceipt, parsed: ParsedReceipt, rawJson: unknown, actorId: string, signal?: AbortSignal,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      signal?.throwIfAborted();
      await this.lockProcessing(tx, processing);
      const receipt = await this.applyEvidence(tx, processing.id, parsed, rawJson, actorId);
      await this.finishBatchItem(tx, processing.batchItemId, 'IMPORTED');
      const link = await tx.receipt.findUnique({ where: { id: receipt.id }, select: { shoppingListId: true } });
      if (link?.shoppingListId) {
        await tx.shoppingSession.updateMany({
          where: { listId: link.shoppingListId, userId: actorId, endedAt: null },
          data: { endedAt: new Date() },
        });
      }
      signal?.throwIfAborted();
      return receipt;
    });
    void this.dispatchPostApplyNotifications(result.id, actorId);
    return result;
  }

  private async dispatchPostApplyNotifications(receiptId: string, actorId: string): Promise<void> {
    if (!this.notifications) return;
    try {
      const [receipt, actor] = await Promise.all([
        this.prisma.receipt.findUnique({
          where: { id: receiptId },
          include: {
            merchant: { select: { name: true } },
            items: { select: { id: true, rawName: true, product: { select: { name: true, categoryId: true } } } },
          },
        }),
        this.prisma.user.findUnique({ where: { id: actorId }, select: { role: true, email: true, person: { select: { name: true } } } }),
      ]);
      if (!receipt) return;

      if (actor?.role === 'CHILD') {
        const who = actor.person?.name ?? actor.email;
        await this.notifications.notify({
          kind: 'RECEIPT_ATTENTION',
          url: '/inbox',
          dedupeKey: `child-upload:${receipt.id}`,
          params: { reason: `${who} uploaded a receipt` },
        });
      }

      if (receipt.reviewReasons.includes('TOTAL_MISMATCH')) {
        await this.notifications.notify({
          kind: 'RECEIPT_ATTENTION',
          url: `/receipts/${receipt.id}`,
          dedupeKey: `total-mismatch:${receipt.id}`,
          accountId: receipt.accountId,
          params: { reason: 'TOTAL_MISMATCH' },
        });
      }

      const itemIds = receipt.items.map((i) => i.id);
      if (itemIds.length) {
        const priceWarnings = await this.prisma.inboxItem.findMany({
          where: { type: 'PRICE_WARNING', status: 'OPEN', entityId: { in: itemIds } },
          select: { entityId: true },
        });
        const itemMap = new Map(receipt.items.map((i) => [i.id, i]));
        for (const warning of priceWarnings) {
          const item = itemMap.get(warning.entityId);
          await this.notifications.notify({
            kind: 'PRICE_ALERT',
            url: `/receipts/${receipt.id}`,
            dedupeKey: `price-warning:${warning.entityId}`,
            accountId: receipt.accountId,
            params: {
              productName: item?.product?.name ?? item?.rawName,
              merchantName: receipt.merchant?.name ?? undefined,
            },
          });
        }
      }

      if (receipt.accountId && receipt.occurredOn) {
        const categories = new Set<string | null>([null]);
        for (const item of receipt.items) {
          if (item.product?.categoryId) categories.add(item.product.categoryId);
        }
        for (const categoryId of categories) {
          await this.notifications.checkBudgetThresholds({
            categoryId,
            occurredOn: receipt.occurredOn,
            accountId: receipt.accountId,
          });
        }
      }
    } catch {
      // Notification errors never impact receipt booking.
    }
  }

  /** Stores eKasa evidence, pending decisions and any expense in the same transaction. */
  private async applyEvidence(
    tx: Prisma.TransactionClient, receiptId: string, parsed: ParsedReceipt, rawJson: unknown, actorId: string,
  ) {
    let current = await tx.receipt.findUniqueOrThrow({ where: { id: receiptId }, include: WITH_TX });
    if (current.accountId) {
      await this.access.lockAccounts(tx, [current.accountId]);
      const scope = await this.access.scope(actorId, tx);
      if (current.transaction) this.access.requireWrite(scope, current.accountId);
      else {
        const accountOk = scope.write.includes(current.accountId) && Boolean(await tx.account.count({
          where: { id: current.accountId, currency: 'EUR', type: { in: [...RECEIPT_ACCOUNT_TYPES] }, archivedAt: null },
        }));
        const cardOk = !current.paymentInstrumentId || Boolean(await tx.paymentInstrument.count({
          where: { id: current.paymentInstrumentId, accountId: current.accountId, archivedAt: null },
        }));
        if (!accountOk || !cardOk) {
          current = await tx.receipt.update({
            where: { id: receiptId }, data: { accountId: null, paymentInstrumentId: null }, include: WITH_TX,
          });
        }
      }
    }

    let merchant = await tx.merchant.upsert({
      where: { ico: parsed.ico },
      create: { ico: parsed.ico, name: parsed.merchantName.slice(0, 200) },
      update: {},
    });
    if (merchant.name === parsed.ico && parsed.merchantName !== parsed.ico) {
      merchant = await tx.merchant.update({
        where: { id: merchant.id }, data: { name: parsed.merchantName.slice(0, 200) },
      });
    }
    const location = parsed.location
      ? await tx.merchantLocation.upsert({
          where: {
            merchantId_addressKey: {
              merchantId: merchant.id,
              addressKey: [parsed.location.street, parsed.location.number, parsed.location.municipality, parsed.location.postalCode]
                .map(lower)
                .join('|')
                .slice(0, 400),
            },
          },
          create: {
            merchantId: merchant.id,
            addressKey: [parsed.location.street, parsed.location.number, parsed.location.municipality, parsed.location.postalCode]
              .map(lower)
              .join('|')
              .slice(0, 400),
            street: parsed.location.street?.slice(0, 200) ?? null,
            number: parsed.location.number?.slice(0, 50) ?? null,
            municipality: parsed.location.municipality?.slice(0, 200) ?? null,
            postalCode: parsed.location.postalCode?.slice(0, 20) ?? null,
          },
          update: {},
        })
      : null;

    // Resolve product mappings for all receipt items
    const normNames = parsed.items.map((item) => normalizeName(item.rawName.slice(0, 200)));
    const mappings = await tx.itemMapping.findMany({
      where: {
        normalizedName: { in: normNames },
        product: { isActive: true },
        OR: [
          { merchantId: merchant.id },
          { merchantId: null },
        ],
      },
      include: {
        product: true,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });

    const resolvedByNormName = new Map<string, typeof mappings[number]>();
    for (const normName of normNames) {
      // exact merchant mapping has priority, then global (merchantId is null)
      const exact = mappings.find((m) => m.normalizedName === normName && m.merchantId === merchant.id);
      if (exact) {
        resolvedByNormName.set(normName, exact);
        continue;
      }
      const global = mappings.find((m) => m.normalizedName === normName && m.merchantId === null);
      if (global) {
        resolvedByNormName.set(normName, global);
      }
    }

    const itemsData = parsed.items.map((item) => {
      const rawName = item.rawName.slice(0, 200);
      const resolved = resolvedByNormName.get(normalizeName(rawName));
      const normalized = item.kind === 'ITEM' ? normalizePrice(item.rawName, item.quantity, item.totalPrice) : null;
      return {
        receiptId,
        position: item.position,
        rawName,
        itemType: item.itemType.slice(0, 10),
        kind: item.kind,
        quantity: item.quantity.toFixed(3),
        totalPrice: item.totalPrice.toFixed(2),
        unitPrice: item.unitPrice?.toFixed(4) ?? null,
        vatRate: item.vatRate?.toFixed(2) ?? null,
        normalizedUnit: normalized?.unit ?? null,
        normalizedUnitPrice: normalized?.unitPrice.toFixed(4) ?? null,
        productId: resolved?.productId ?? null,
        productVariantId: resolved?.productVariantId ?? null,
        mappingSource: resolved?.source ?? null,
      };
    });

    // Identical evidence keeps its line ID, events, tags and reviewed amount.
    await tx.$queryRaw`SELECT id FROM receipt_items WHERE receipt_id = ${receiptId}::uuid ORDER BY id FOR NO KEY UPDATE`;
    const previousItems = await tx.receiptItem.findMany({ where: { receiptId } });
    const byPosition = new Map(previousItems.map((item) => [item.position, item]));
    const retained = new Set<string>();
    const newItems: typeof itemsData = [];
    const savedItems: ItemRow[] = [];
    for (const data of itemsData) {
      const previous = byPosition.get(data.position);
      if (previous && previous.rawName === data.rawName && previous.itemType === data.itemType && previous.kind === data.kind
        && previous.quantity.equals(data.quantity) && previous.totalPrice.equals(data.totalPrice)
        && (previous.vatRate?.toFixed(2) ?? null) === data.vatRate) {
        retained.add(previous.id);
        const mapping = previous.mappingSource === 'MANUAL' ? {
          productId: previous.productId, productVariantId: previous.productVariantId, mappingSource: previous.mappingSource,
        } : {};
        savedItems.push(await tx.receiptItem.update({
          where: { id: previous.id },
          data: { ...data, ...mapping, beneficiaryId: previous.inheritsBeneficiary ? current.beneficiaryId : undefined, updatedAt: new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1)) },
          include: eventReference,
        }));
      } else {
        newItems.push(data);
      }
    }
    const removedIds = previousItems.filter(({ id }) => !retained.has(id)).map(({ id }) => id);
    if (removedIds.length) {
      await this.inbox.closeOpenItems(tx, { entityType: 'RECEIPT_ITEM', entityId: { in: removedIds } }, actorId, 'DISMISSED');
      await tx.receiptItem.deleteMany({ where: { id: { in: removedIds } } });
      await this.tags.removeReceiptItems(tx, removedIds, actorId);
    }
    if (newItems.length) {
      savedItems.push(...await tx.receiptItem.createManyAndReturn({
        data: newItems.map((item) => ({ ...item, beneficiaryId: current.beneficiaryId })),
        include: eventReference,
      }));
    }

    await this.autoAllocateInlineDiscounts(receiptId, savedItems, tx);
    await reconcileReceiptWithShoppingLists(tx, receiptId);

    const priceSettings = await this.priceSettings(tx);
    const categories = new Map(mappings.map(({ product }) => [product.id, product.categoryId]));
    for (const item of savedItems) {
      if (item.kind !== 'ITEM') continue;
      if (!item.productId) {
        await this.inbox.closeOpenItems(tx, { type: 'PRICE_WARNING', entityId: item.id }, actorId, 'DISMISSED');
        const pendingSuggestion = await tx.inboxItem.count({ where: { type: 'AI_SUGGESTION', entityId: item.id, status: 'OPEN' } });
        if (!pendingSuggestion) await this.inbox.createItem('UNKNOWN_PRODUCT', 'RECEIPT_ITEM', item.id, null, tx);
        continue;
      }
      await this.inbox.closeOpenItems(tx, { type: { in: ['UNKNOWN_PRODUCT', 'AI_SUGGESTION'] }, entityId: item.id }, actorId, 'RESOLVED');
      if (categories.get(item.productId) === null) await this.inbox.createItem('UNKNOWN_CATEGORY', 'PRODUCT', item.productId, null, tx);
      await this.syncPriceWarning(item.id, parsed.issuedAt, actorId, priceSettings, tx);
    }

    const lineTotal = savedItems.reduce((sum, item) => sum.plus((item.reviewedTotalPrice ?? item.totalPrice).toString()), new Decimal(0));
    const reviewReasons: ReviewReason[] = [...parsed.reviewReasons];
    if (!lineTotal.equals(parsed.total)) {
      const sums = { lineTotal: lineTotal.toFixed(2), receiptTotal: parsed.total.toFixed(2) };
      const previous = await tx.inboxItem.findUnique({
        where: { type_entityId: { type: 'RECEIPT_TOTAL_MISMATCH', entityId: receiptId } },
      });
      const accepted = previous?.status === 'RESOLVED' && previous.payload &&
        typeof previous.payload === 'object' && !Array.isArray(previous.payload) &&
        previous.payload.lineTotal === sums.lineTotal && previous.payload.receiptTotal === sums.receiptTotal;
      if (!accepted) {
        reviewReasons.push('TOTAL_MISMATCH');
        await this.inbox.createItem('RECEIPT_TOTAL_MISMATCH', 'RECEIPT', receiptId, sums, tx, true);
      }
    } else {
      await this.inbox.closeOpenItems(tx, { type: 'RECEIPT_TOTAL_MISMATCH', entityId: receiptId }, actorId, 'RESOLVED');
    }
    if (!current.accountId) {
      await this.inbox.createItem('ACCOUNT_REQUIRED', 'RECEIPT', receiptId, null, tx, true);
    } else {
      await this.inbox.closeOpenItems(tx, { type: 'ACCOUNT_REQUIRED', entityId: receiptId }, actorId, 'RESOLVED');
    }
    await this.inbox.closeOpenItems(tx, { type: 'FAILED_IMPORT', entityId: receiptId }, actorId, 'RESOLVED');

    const pending = await this.inbox.receiptHasOpenItems(receiptId, tx);
    const status = pending || parsed.reviewReasons.length ? 'NEEDS_REVIEW' : 'PROCESSED';
    const receipt = await tx.receipt.update({
      where: { id: receiptId },
      data: {
        status,
        failureReason: null,
        merchantId: merchant.id,
        locationId: location?.id ?? null,
        issuedAt: parsed.issuedAt,
        occurredOn: new Date(`${parsed.occurredOn}T00:00:00.000Z`),
        totalAmount: parsed.total.toFixed(2),
        currency: 'EUR',
        receiptType: parsed.receiptType.slice(0, 20),
        cashRegisterCode: parsed.cashRegisterCode?.slice(0, 50) ?? null,
        reviewReasons,
        rawJson: rawJson as Prisma.InputJsonValue,
        attempts: { increment: 1 },
      },
      include: WITH_TX_MERCHANT,
    });

    const linkedReceipt = await this.bookExpense(receipt, merchant.name, actorId, tx);
    await this.audit.record({ actorId, entityType: 'receipt', entityId: receiptId, action: 'receipt.import', after: receiptView(linkedReceipt) }, tx);
    const tags = await this.tags.forTargets(tx, 'RECEIPT_ITEM', savedItems.map(({ id }) => id));
    return {
      ...receiptView(linkedReceipt),
      items: savedItems.sort((a, b) => a.position - b.position)
        .map((item) => ({ ...itemView(item), tags: tags.get(item.id) ?? [] })),
    };
  }

  private async bookExpense(receipt: ReceiptRow, merchantName: string | null, actorId: string, tx: Prisma.TransactionClient) {
    if (!receipt.accountId || !receipt.totalAmount || !receipt.occurredOn) return receipt;
    const data = {
      amount: receipt.totalAmount,
      accountAmount: receipt.totalAmount,
      amountEur: receipt.totalAmount,
      occurredOn: receipt.occurredOn,
      merchantId: receipt.merchantId,
      description: merchantName?.slice(0, 500) ?? null,
    };
    const existingId = receipt.transaction?.id;
    const before = existingId ? await tx.transaction.findUniqueOrThrow({ where: { id: existingId } }) : null;
    const account = await tx.account.findUniqueOrThrow({ where: { id: receipt.accountId }, select: { defaultAffectsBalance: true } });
    const affectsBalance = receipt.affectsBalance ?? before?.affectsBalance ?? account.defaultAffectsBalance;
    const transaction = existingId
      ? await tx.transaction.update({
          where: { id: existingId },
          data: {
            ...data,
            accountId: receipt.accountId,
            paymentInstrumentId: receipt.paymentInstrumentId,
            payerPersonId: receipt.payerPersonId,
            beneficiaryId: receipt.beneficiaryId,
            affectsBalance,
            updatedAt: new Date(Math.max(Date.now(), before!.updatedAt.getTime() + 1)),
          },
        })
      : await tx.transaction.create({ data: {
          ...data,
          type: 'EXPENSE',
          accountId: receipt.accountId,
          paymentInstrumentId: receipt.paymentInstrumentId,
          payerPersonId: receipt.payerPersonId,
          affectsBalance,
          currency: 'EUR',
          beneficiaryId: receipt.beneficiaryId,
          receiptId: receipt.id,
          createdBy: actorId,
        } });
    await this.audit.record({
      actorId, entityType: 'transaction', entityId: transaction.id,
      action: existingId ? 'transaction.update' : 'transaction.create',
      before: before ? transactionView(before) : null, after: transactionView(transaction),
    }, tx);
    if (receipt.affectsBalance !== affectsBalance) {
      return tx.receipt.update({ where: { id: receipt.id }, data: { affectsBalance, updatedAt: receipt.updatedAt }, include: WITH_TX_MERCHANT });
    }
    return { ...receipt, transaction: { id: transaction.id } };
  }

  async lockReceipt(id: string, tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT id FROM receipts WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private async changePayment(
    before: ReceiptRow,
    accountId: string,
    beneficiaryId: string | null,
    actorId: string,
    tx: Prisma.TransactionClient,
    options: { affectsBalance?: boolean; paymentInstrumentId?: string | null; payerPersonId?: string | null } = {},
  ) {
    await this.access.lockAccounts(tx, [before.accountId, accountId]);
    this.access.requireWrite(await this.access.scope(actorId, tx), before.accountId);
    const paymentInstrumentId = options.paymentInstrumentId === undefined
      ? (before.accountId === accountId ? before.paymentInstrumentId : null)
      : (options.paymentInstrumentId?.toLowerCase() ?? null);
    const payerPersonId = options.payerPersonId === undefined
      ? before.payerPersonId
      : (options.payerPersonId?.toLowerCase() ?? null);
    await this.validateImportOptions(
      {
        accountId,
        beneficiaryId: beneficiaryId ?? undefined,
        paymentInstrumentId: paymentInstrumentId ?? undefined,
        payerPersonId: payerPersonId ?? undefined,
      },
      actorId,
      tx,
      before,
    );
    const receipt = await tx.receipt.update({
      where: { id: before.id }, data: {
        accountId,
        paymentInstrumentId,
        payerPersonId,
        beneficiaryId,
        affectsBalance: options.affectsBalance,
        updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
      }, include: WITH_TX_MERCHANT,
    });
    if (before.beneficiaryId !== beneficiaryId) {
      await tx.receiptItem.updateMany({
        where: { receiptId: receipt.id, inheritsBeneficiary: true }, data: { beneficiaryId },
      });
    }
    const linked = await this.bookExpense(receipt, receipt.merchant?.name ?? null, actorId, tx);
    await this.audit.record({
      actorId, entityType: 'receipt', entityId: receipt.id,
      action: before.transaction ? 'receipt.correct_payment' : 'receipt.attach_account',
      before: receiptView(before), after: receiptView(linked),
    }, tx);
    await this.inbox.closeOpenItems(tx, { type: 'ACCOUNT_REQUIRED', entityId: receipt.id }, actorId, 'RESOLVED');
    await this.inbox.reevaluateReceipt(receipt.id, tx, actorId);
    return receiptView(await tx.receipt.findUniqueOrThrow({ where: { id: receipt.id }, include: WITH_TX_MERCHANT }));
  }

  async attachAccount(
    receiptId: string,
    accountId: string,
    actorId: string,
    tx: Prisma.TransactionClient,
    beneficiaryId?: string | null,
    payment: { paymentInstrumentId?: string | null; payerPersonId?: string | null } = {},
  ) {
    await this.lockReceipt(receiptId, tx);
    const before = await tx.receipt.findUnique({ where: { id: receiptId }, include: WITH_TX_MERCHANT });
    if (!before) throw new NotFoundException();
    if (before.transaction) {
      if (before.accountId !== accountId) throw new ConflictException();
      return;
    }
    await this.changePayment(
      before,
      accountId.toLowerCase(),
      beneficiaryId === undefined ? before.beneficiaryId : beneficiaryId,
      actorId,
      tx,
      payment,
    );
  }

  async correctPayment(receiptId: string, dto: ReceiptPaymentDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockReceipt(receiptId, tx);
      const before = await tx.receipt.findUnique({ where: { id: receiptId }, include: WITH_TX_MERCHANT });
      if (!before) throw new NotFoundException();
      this.access.requireWrite(await this.access.scope(actorId, tx), before.accountId);
      if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException('RECEIPT_PAYMENT_CHANGED');
      if (!before.totalAmount || !before.occurredOn || !['PROCESSED', 'NEEDS_REVIEW'].includes(before.status)) {
        throw new ConflictException('RECEIPT_UNAVAILABLE');
      }
      return this.changePayment(
        before,
        dto.accountId.toLowerCase(),
        dto.beneficiaryId?.toLowerCase() ?? null,
        actorId,
        tx,
        {
          affectsBalance: dto.affectsBalance,
          paymentInstrumentId: dto.paymentInstrumentId,
          payerPersonId: dto.payerPersonId,
        },
      );
    });
  }

  async keepDuplicateSeparate(receiptId: string, actorId: string, tx: Prisma.TransactionClient) {
    const before = await tx.receipt.findUnique({
      where: { id: receiptId }, include: { ...WITH_TX, duplicateOf: { select: { rawJson: true, status: true, accountId: true } } },
    });
    if (!before) throw new NotFoundException();
    if (before.status !== 'DUPLICATE') throw new ConflictException('RECEIPT_IS_ALREADY_SEPARATE');
    const original = before.duplicateOf;
    this.access.requireRead(await this.access.scope(actorId, tx), original?.accountId);
    if (!original?.rawJson || (original.status !== 'PROCESSED' && original.status !== 'NEEDS_REVIEW')) {
      throw new ConflictException({ error: 'DUPLICATE_SOURCE_UNAVAILABLE', message: 'The original receipt is unavailable' });
    }
    const parsed = parseEkasaResponse(original.rawJson);
    if (!parsed || parsed.uid !== before.uid) throw new ConflictException('DUPLICATE_SOURCE_UNAVAILABLE');
    if (before.accountId) {
      const account = await tx.account.findUnique({ where: { id: before.accountId } });
      if (!account || account.archivedAt || account.currency !== 'EUR' || !isReceiptAccountType(account.type)) {
        throw new BadRequestException({ error: 'INVALID_EUR_ACCOUNT', message: 'Choose an active EUR spending account' });
      }
    }
    await tx.receipt.update({
      where: { id: receiptId }, data: { status: 'PROCESSING', duplicateOfReceiptId: null, confirmedSeparate: true },
    });
    const after = await this.applyEvidence(tx, receiptId, parsed, original.rawJson, actorId);
    const { items: _items, ...view } = after;
    await this.audit.record({ actorId, entityType: 'receipt', entityId: receiptId, action: 'receipt.keep_separate', before: receiptView(before), after: view }, tx);
  }

  async acceptReceiptTotal(receiptId: string, actorId: string, tx: Prisma.TransactionClient) {
    const receipt = await tx.receipt.findUnique({ where: { id: receiptId }, include: WITH_TX_MERCHANT });
    if (!receipt?.totalAmount || receipt.status !== 'NEEDS_REVIEW') throw new ConflictException('RECEIPT_UNAVAILABLE');
    const after = await tx.receipt.update({
      where: { id: receiptId }, data: { reviewReasons: receipt.reviewReasons.filter((reason) => reason !== 'TOTAL_MISMATCH') },
      include: WITH_TX_MERCHANT,
    });
    await this.audit.record({
      actorId, entityType: 'receipt', entityId: receiptId, action: 'receipt.accept_total',
      before: receiptView(receipt), after: receiptView(after),
    }, tx);
  }

  async correctLineTotals(receiptId: string, corrections: ReceiptLineCorrectionDto[], actorId: string, tx: Prisma.TransactionClient) {
    const receipt = await tx.receipt.findUnique({ where: { id: receiptId }, include: { items: true } });
    if (!receipt?.totalAmount || !receipt.issuedAt || receipt.status !== 'NEEDS_REVIEW') throw new ConflictException('RECEIPT_UNAVAILABLE');
    const changes = new Map(corrections.map(({ itemId, totalPrice }) => [itemId.toLowerCase(), new Decimal(totalPrice.replace(',', '.'))]));
    if (changes.size !== corrections.length || [...changes.keys()].some((id) => !receipt.items.some((item) => item.id === id))) {
      throw new BadRequestException('INVALID_RECEIPT_LINE');
    }
    const total = receipt.items.reduce((sum, line) => sum.plus(changes.get(line.id) ?? (line.reviewedTotalPrice ?? line.totalPrice).toString()), new Decimal(0));
    if (!total.equals(receipt.totalAmount.toString())) {
      throw new BadRequestException({ error: 'RECEIPT_TOTAL_STILL_MISMATCHED', message: 'The corrected lines must add up to the receipt total' });
    }
    const settings = await this.priceSettings(tx);
    for (const before of receipt.items) {
      const amount = changes.get(before.id);
      if (!amount) continue;
      const after = await tx.receiptItem.update({ where: { id: before.id }, data: { reviewedTotalPrice: amount.toFixed(2), updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)) } });
      await this.audit.record({ actorId, entityType: 'receipt_item', entityId: before.id, action: 'receipt_item.correct_total', before, after }, tx);
      await this.syncPriceWarning(before.id, receipt.issuedAt, actorId, settings, tx);
    }
    await tx.receipt.update({ where: { id: receiptId }, data: { reviewReasons: receipt.reviewReasons.filter((reason) => reason !== 'TOTAL_MISMATCH') } });
  }

  async mapReviewedItem(
    id: string, productId: string, productVariantId: string | null, source: 'MANUAL' | 'AI',
    actorId: string, tx: Prisma.TransactionClient,
  ) {
    const line = await tx.receiptItem.findUnique({
      where: { id }, include: { receipt: { select: { merchantId: true, issuedAt: true, accountId: true } } },
    });
    if (!line || line.kind !== 'ITEM') throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
    const write = (await this.access.scope(actorId, tx)).write;
    const { merchantId } = line.receipt;
    const name = normalizeName(line.rawName);
    const candidates = merchantId ? await tx.receiptItem.findMany({
      where: { id: { not: id }, kind: 'ITEM', productId: null, receipt: { merchantId, ...readableReceipts(write) } },
      include: { receipt: { select: { merchantId: true, issuedAt: true, accountId: true } } },
    }) : [];
    const matching = candidates.filter((candidate) => normalizeName(candidate.rawName) === name);
    const pending = await this.openProductDecisions(matching.map((candidate) => candidate.id), tx);
    const related = matching.filter((candidate) => pending.has(candidate.id));
    const otherReceiptIds = [...new Set(related.map((candidate) => candidate.receiptId))].filter((receiptId) => receiptId !== line.receiptId).sort();
    for (const receiptId of otherReceiptIds) await this.lockReceipt(receiptId, tx);
    const stillOpen = await this.openProductDecisions(related.map((candidate) => candidate.id), tx);

    await this.applyProductMapping(
      merchantId, name, productId, productVariantId, source, actorId, tx,
      [line, ...related.filter((candidate) => stillOpen.has(candidate.id))],
    );
  }

  async applyProductMapping(
    merchantId: string | null, name: string, productId: string, productVariantId: string | null,
    source: 'MANUAL' | 'AI', actorId: string, tx: Prisma.TransactionClient,
    lines: { id: string; receiptId: string; receipt: { issuedAt: Date | null; accountId: string | null } }[],
  ) {
    await this.access.lockAccounts(tx, lines.map((line) => line.receipt.accountId));
    const scope = await this.access.scope(actorId, tx);
    for (const matched of lines) this.access.requireWrite(scope, matched.receipt.accountId);
    await this.checkProduct(productId, productVariantId, tx);
    await this.saveMapping(merchantId, name, productId, productVariantId, source, actorId, tx);
    const settings = await this.priceSettings(tx);
    for (const match of lines) {
      const before = await tx.receiptItem.findUniqueOrThrow({ where: { id: match.id } });
      const after = await tx.receiptItem.update({
        where: { id: match.id }, data: {
          productId, productVariantId, mappingSource: source,
          updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
        },
      });
      await this.audit.record({ actorId, entityType: 'receipt_item', entityId: match.id, action: 'receipt_item.update', before, after }, tx);
      await this.closeProductDecisions(match.id, actorId, tx);
      if (match.receipt.issuedAt) await this.syncPriceWarning(match.id, match.receipt.issuedAt, actorId, settings, tx);
    }
    for (const receiptId of new Set(lines.map((line) => line.receiptId))) {
      await reconcileReceiptWithShoppingLists(tx, receiptId);
      await this.inbox.reevaluateReceipt(receiptId, tx, actorId);
    }
  }

  async openProductDecisions(ids: string[], tx: Prisma.TransactionClient) {
    if (!ids.length) return new Set<string>();
    const items = await tx.inboxItem.findMany({ where: {
      status: 'OPEN', type: { in: ['UNKNOWN_PRODUCT', 'AI_SUGGESTION'] }, entityType: 'RECEIPT_ITEM', entityId: { in: ids },
    }, select: { entityId: true } });
    return new Set(items.map(({ entityId }) => entityId));
  }

  private closeProductDecisions(id: string, actorId: string, tx: Prisma.TransactionClient) {
    return this.inbox.closeOpenItems(tx, { type: { in: ['UNKNOWN_PRODUCT', 'AI_SUGGESTION'] }, entityId: id }, actorId, 'RESOLVED');
  }

  private async checkProduct(productId: string | null, variantId: string | null, tx: Prisma.TransactionClient) {
    if (productId) {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
      if (!product.categoryId) await this.inbox.createItem('UNKNOWN_CATEGORY', 'PRODUCT', product.id, null, tx);
    }
    if (variantId) {
      const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
      if (!variant) throw new NotFoundException('VARIANT_NOT_FOUND');
      if (variant.productId !== productId) throw new ConflictException('VARIANT_DOES_NOT_BELONG_TO_PRODUCT');
    }
  }

  private async saveMapping(
    merchantId: string | null, normalizedName: string, productId: string, productVariantId: string | null,
    source: 'AI' | 'MANUAL', actorId: string, tx: Prisma.TransactionClient,
  ) {
    const where = merchantId ? { merchantId_normalizedName: { merchantId, normalizedName } } : null;
    const before = await tx.itemMapping.findFirst({
      where: { merchantId, normalizedName }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const staleSuggestion = () => new ConflictException({ error: 'AI_SUGGESTION_CHANGED', message: 'This receipt name already has a mapping' });
    if (source === 'AI' && before && before.source !== 'AI') {
      throw staleSuggestion();
    }
    const data = { productId, productVariantId, source, confirmedBy: actorId };
    const create = { merchantId, normalizedName, ...data };
    let after;
    if (source === 'MANUAL') {
      after = where
        ? await tx.itemMapping.upsert({ where, create, update: data })
        : before
          ? await tx.itemMapping.update({ where: { id: before.id }, data })
          : await tx.itemMapping.create({ data: create });
    } else if (before) {
      [after] = await tx.itemMapping.updateManyAndReturn({ where: { id: before.id, source: 'AI', updatedAt: before.updatedAt }, data });
    } else {
      [after] = await tx.itemMapping.createManyAndReturn({ data: create, skipDuplicates: true });
    }
    if (!after) throw staleSuggestion();
    await this.audit.record({ actorId, entityType: 'item_mapping', entityId: after.id, action: before ? 'item_mapping.update' : 'item_mapping.create', before, after }, tx);
  }

  private async priceSettings(tx: Prisma.TransactionClient) {
    return priceWarningSettingsView(await tx.setting.findUnique({ where: { key: PRICE_WARNING_SETTINGS_KEY } }));
  }

  private async syncPriceWarning(id: string, issuedAt: Date, actorId: string, settings: PriceWarningSettings, tx: Prisma.TransactionClient) {
    const item = await tx.receiptItem.findUniqueOrThrow({ where: { id }, select: {
      ...priceLineFields, kind: true, productId: true, receiptId: true, product: { select: { defaultUnit: true, categoryId: true } },
    } });
    const warning = item.kind === 'ITEM' && item.productId
      ? await detectPriceWarning(
          tx,
          { ...item, productId: item.productId },
          issuedAt,
          item.product?.defaultUnit ?? null,
          settings,
          item.product?.categoryId ?? null,
        )
      : null;
    if (!warning) {
      await this.inbox.closeOpenItems(tx, { type: 'PRICE_WARNING', entityId: id }, actorId, 'DISMISSED');
      return;
    }
    const existing = await tx.inboxItem.findUnique({ where: { type_entityId: { type: 'PRICE_WARNING', entityId: id } } });
    const previous = existing?.payload;
    const samePrice = previous && typeof previous === 'object' && !Array.isArray(previous) &&
      previous.productId === warning.productId && previous.productVariantId === warning.productVariantId &&
      previous.unit === warning.unit && previous.unitPrice === warning.unitPrice &&
      previous.medianUnitPrice === warning.medianUnitPrice &&
      (previous.ruleId ?? null) === (warning.ruleId ?? null) &&
      (previous.ruleKind ?? null) === (warning.ruleKind ?? null) &&
      (previous.targetUnitPrice ?? null) === (warning.targetUnitPrice ?? null) &&
      JSON.stringify(previous.historyReceiptIds) === JSON.stringify(warning.historyReceiptIds);
    if (!samePrice) await this.inbox.createItem('PRICE_WARNING', 'RECEIPT_ITEM', id, warning as Prisma.InputJsonObject, tx, true);
  }

  async updateItem(id: string, dto: UpdateReceiptItemDto, actorId: string) {
    const txResult = await this.prisma.$transaction(async (tx) => {
      const location = await tx.receiptItem.findUnique({ where: { id }, select: { receiptId: true } });
      if (!location) throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
      await this.lockReceipt(location.receiptId, tx);
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM receipt_items WHERE id = ${id}::uuid FOR NO KEY UPDATE
      `;
      if (!locked) throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
      const before = await tx.receiptItem.findUnique({
        where: { id },
        include: { receipt: { select: { merchantId: true, issuedAt: true, accountId: true } } },
      });
      if (!before) throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
      await this.access.lockAccounts(tx, [before.receipt.accountId]);
      this.access.requireWrite(await this.access.scope(actorId, tx), before.receipt.accountId);
      if (dto.updatedAt !== undefined && before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException();
      const { receipt, ...beforeItem } = before;

      const productId = dto.productId !== undefined ? dto.productId : before.productId;
      const productVariantId = dto.productVariantId !== undefined ? dto.productVariantId : before.productVariantId;
      const beneficiaryId = dto.beneficiaryId !== undefined ? dto.beneficiaryId : before.beneficiaryId;
      const eventId = dto.eventId?.toLowerCase();
      if (eventId) await this.events.requireActive(tx, eventId);
      const mappingChanged = dto.productId !== undefined || dto.productVariantId !== undefined;

      if (mappingChanged) await this.checkProduct(productId, productVariantId, tx);
      if (dto.beneficiaryId && beneficiaryId) {
        const person = await tx.person.findUnique({ where: { id: beneficiaryId } });
        if (!person) throw new NotFoundException('BENEFICIARY_NOT_FOUND');
      }
      if (mappingChanged && productId && receipt.merchantId) {
        await this.saveMapping(receipt.merchantId, normalizeName(before.rawName), productId, productVariantId, 'MANUAL', actorId, tx);
      }

      const { event, ...after } = await tx.receiptItem.update({
        where: { id },
        data: {
          productId: productId ?? null,
          productVariantId: productVariantId ?? null,
          beneficiaryId: beneficiaryId ?? null,
          inheritsBeneficiary: dto.beneficiaryId === undefined ? undefined : false,
          eventId: dto.eventId === undefined ? undefined : eventId ?? null,
          mappingSource: mappingChanged ? (productId ? 'MANUAL' : null) : before.mappingSource,
          updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
        },
        include: eventReference,
      });
      const { tags } = await this.tags.replace(tx, 'RECEIPT_ITEM', after.id, dto.tagIds, actorId);

      await this.audit.record(
        {
          actorId,
          entityType: 'receipt_item',
          entityId: id,
          action: 'receipt_item.update',
          before: beforeItem,
          after,
        },
        tx,
      );

      if (mappingChanged) {
        if (productId) await this.closeProductDecisions(id, actorId, tx);
        else if (after.kind === 'ITEM') await this.inbox.createItem('UNKNOWN_PRODUCT', 'RECEIPT_ITEM', id, null, tx, true);
        if (receipt.issuedAt) await this.syncPriceWarning(id, receipt.issuedAt, actorId, await this.priceSettings(tx), tx);
        await this.inbox.reevaluateReceipt(before.receiptId, tx, actorId);
      }

      const shoppingListSuggestion =
        eventId && eventId !== before.eventId && after.kind === 'ITEM'
          ? await this.buildShoppingListSuggestion(after, eventId, tx)
          : null;

      return {
        view: { ...itemView({ ...after, event }), tags, shoppingListSuggestion },
        notifyPriceCheck: mappingChanged ? { receiptId: before.receiptId, accountId: receipt.accountId, productName: after.rawName } : null,
      };
    });
    if (txResult.notifyPriceCheck && this.notifications) {
      const openWarning = await this.prisma.inboxItem.findFirst({
        where: { type: 'PRICE_WARNING', status: 'OPEN', entityId: id },
        select: { id: true },
      });
      if (openWarning) {
        const mapped = await this.prisma.receiptItem.findUnique({
          where: { id },
          select: {
            rawName: true,
            product: { select: { name: true } },
            receipt: { select: { merchant: { select: { name: true } } } },
          },
        });
        void this.notifications.notify({
          kind: 'PRICE_ALERT',
          url: `/receipts/${txResult.notifyPriceCheck.receiptId}`,
          dedupeKey: `price-warning:${id}`,
          accountId: txResult.notifyPriceCheck.accountId,
          params: {
            productName: mapped?.product?.name ?? mapped?.rawName ?? txResult.notifyPriceCheck.productName,
            merchantName: mapped?.receipt.merchant?.name ?? undefined,
          },
        });
      }
    }
    return txResult.view;
  }

  /**
   * When a user assigns a receipt item to an event (e.g., yearly Vianoce), check whether that item
   * is already on any non-archived shopping list linked to the event. If missing and either the event
   * has a linked list or is recurring, return a prompt payload so the UI can offer adding it for future occurrences.
   */
  private async buildShoppingListSuggestion(
    item: {
      id: string;
      rawName: string;
      quantity: Prisma.Decimal;
      productId: string | null;
      productVariantId: string | null;
      normalizedUnit: NormalizedUnit | null;
    },
    eventId: string,
    tx: Prisma.TransactionClient,
  ) {
    const targetEvent = await tx.event.findFirst({
      where: { id: eventId, deletedAt: null },
      select: {
        id: true,
        name: true,
        recurrence: true,
        shoppingLists: {
          where: { status: { not: 'ARCHIVED' } },
          orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            name: true,
            status: true,
            items: { select: { productId: true, customName: true } },
          },
        },
      },
    });
    if (!targetEvent) return null;

    const isRecurring = targetEvent.recurrence !== 'NONE';
    if (!isRecurring && targetEvent.shoppingLists.length === 0) return null;

    const product = item.productId
      ? await tx.product.findUnique({
          where: { id: item.productId },
          select: { name: true, defaultUnit: true, brand: { select: { name: true } } },
        })
      : null;

    const normalizedRaw = item.rawName.trim().toLowerCase();
    const normalizedProduct = product?.name.trim().toLowerCase() ?? null;

    const alreadyPresent = targetEvent.shoppingLists.some((list) =>
      list.items.some((entry) => {
        if (item.productId && entry.productId === item.productId) return true;
        const entryCustom = entry.customName?.trim().toLowerCase();
        if (!entryCustom) return false;
        return entryCustom === normalizedRaw || (normalizedProduct !== null && entryCustom === normalizedProduct);
      }),
    );
    if (alreadyPresent) return null;

    const label = product
      ? product.brand
        ? `${product.brand.name} · ${product.name}`
        : product.name
      : item.rawName;
    const rawQty = item.quantity.toFixed(3).replace(/\.?0+$/, '');
    const quantity = Number(rawQty) > 0 ? rawQty : '1';

    return {
      eventId: targetEvent.id,
      eventName: targetEvent.name,
      isRecurring,
      lists: targetEvent.shoppingLists.map(({ id, name, status }) => ({ id, name, status })),
      suggestedItem: {
        productId: item.productId,
        productVariantId: item.productVariantId,
        customName: item.productId ? null : item.rawName.slice(0, 200),
        label,
        quantity,
        unit: item.normalizedUnit ?? product?.defaultUnit ?? null,
        purchasedReceiptItemId: item.id,
      },
    };
  }

  /** Automatically links unambiguous 1-to-1 inline discounts while preserving manual allocations on reprocess. */
  private async autoAllocateInlineDiscounts(
    receiptId: string,
    savedItems: ItemRow[],
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const discountLines = savedItems
      .filter((i) => i.kind === 'DISCOUNT' && new Decimal((i.reviewedTotalPrice ?? i.totalPrice).toString()).lt(0))
      .sort((a, b) => a.position - b.position);
    if (!discountLines.length) return;

    const existing = await tx.receiptItemDiscountAllocation.findMany({
      where: { receiptId },
      select: { discountItemId: true, targetItemId: true, amount: true },
    });
    const allocatedDiscountIds = new Set(existing.map((e) => e.discountItemId));
    const availableByTarget = new Map<string, Decimal>();
    for (const item of savedItems) {
      if (item.kind !== 'ITEM') continue;
      availableByTarget.set(item.id, new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString()));
    }
    for (const alloc of existing) {
      const cur = availableByTarget.get(alloc.targetItemId);
      if (cur) availableByTarget.set(alloc.targetItemId, cur.minus(alloc.amount.toString()));
    }

    const inputs: ReceiptDiscountLineInput[] = savedItems
      .sort((a, b) => a.position - b.position)
      .map((item) => ({
        id: item.id,
        position: item.position,
        rawName: item.rawName,
        kind: item.kind,
        effectiveTotal: new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString()),
      }));
    const inputById = new Map(inputs.map((i) => [i.id, i]));
    const updatedTargetIds = new Set<string>();

    for (const d of discountLines) {
      if (allocatedDiscountIds.has(d.id)) continue;
      const lineInput = inputById.get(d.id)!;
      const targetId = detectInlineDiscountTarget(lineInput, inputs, availableByTarget);
      if (!targetId) continue;
      const amount = lineInput.effectiveTotal.abs();
      await tx.receiptItemDiscountAllocation.create({
        data: {
          receiptId,
          discountItemId: d.id,
          targetItemId: targetId,
          amount: amount.toFixed(2),
          source: 'AUTO_INLINE',
        },
      });
      availableByTarget.set(targetId, (availableByTarget.get(targetId) ?? new Decimal(0)).minus(amount));
      updatedTargetIds.add(targetId);
    }

    if (updatedTargetIds.size) {
      await this.refreshNormalizedPrices(tx, [...updatedTargetIds]);
    }
  }

  private async refreshNormalizedPrices(tx: Prisma.TransactionClient, itemIds: string[]): Promise<void> {
    if (!itemIds.length) return;
    const rows = await tx.receiptItem.findMany({
      where: { id: { in: itemIds }, kind: 'ITEM' },
      select: { id: true, rawName: true, quantity: true, totalPrice: true, reviewedTotalPrice: true, receivedDiscounts: { select: { amount: true } } },
    });
    for (const row of rows) {
      const net = effectiveLineTotal(row);
      const qty = new Decimal(row.quantity.toString());
      const normalized = net.gt(0) && qty.gt(0) ? normalizePrice(row.rawName, qty, net) : null;
      await tx.receiptItem.update({
        where: { id: row.id },
        data: {
          normalizedUnit: normalized?.unit ?? null,
          normalizedUnitPrice: normalized?.unitPrice.toFixed(4) ?? null,
        },
      });
    }
  }

  private async loadDiscountContext(
    tx: Prisma.TransactionClient,
    receiptId: string,
    discountItemId: string,
    actorId: string,
  ) {
    await this.lockReceipt(receiptId, tx);
    const receipt = await tx.receipt.findUnique({
      where: { id: receiptId },
      select: {
        id: true,
        accountId: true,
        issuedAt: true,
        items: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            kind: true,
            totalPrice: true,
            reviewedTotalPrice: true,
            receivedDiscounts: { select: { discountItemId: true, amount: true } },
            givenDiscounts: { select: { id: true, targetItemId: true, amount: true, source: true } },
          },
        },
      },
    });
    if (!receipt) throw new NotFoundException('RECEIPT_NOT_FOUND');
    await this.access.lockAccounts(tx, [receipt.accountId]);
    this.access.requireWrite(await this.access.scope(actorId, tx), receipt.accountId);

    const discountItem = receipt.items.find((i) => i.id === discountItemId);
    if (!discountItem) throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
    const discountTotal = new Decimal((discountItem.reviewedTotalPrice ?? discountItem.totalPrice).toString());
    if (discountItem.kind !== 'DISCOUNT' || !discountTotal.lt(0)) {
      throw new BadRequestException({ error: 'NOT_A_DISCOUNT_LINE', message: 'Selected receipt line is not a negative discount' });
    }

    // Available net total on each ITEM line excluding allocations from THIS discount line.
    const availableByItem = new Map<string, Decimal>();
    for (const item of receipt.items) {
      if (item.kind !== 'ITEM') continue;
      let avail = new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString());
      for (const d of item.receivedDiscounts) {
        if (d.discountItemId !== discountItemId) avail = avail.minus(d.amount.toString());
      }
      availableByItem.set(item.id, Decimal.max(0, avail));
    }

    return {
      receipt,
      discountItem,
      discountAbs: discountTotal.abs(),
      availableByItem,
    };
  }

  private async replaceDiscountAllocations(
    receiptId: string,
    discountItemId: string,
    actorId: string,
    source: 'MANUAL' | 'AUTO_PROPORTIONAL',
    compute: (ctx: Awaited<ReturnType<ReceiptsService['loadDiscountContext']>>) => { targetItemId: string; amount: Decimal }[],
  ) {
    await this.prisma.$transaction(async (tx) => {
      const ctx = await this.loadDiscountContext(tx, receiptId, discountItemId, actorId);
      const next = compute(ctx);
      const previous = ctx.discountItem.givenDiscounts.map((d) => ({
        targetItemId: d.targetItemId,
        amount: toMoneyString(d.amount),
        source: d.source,
      }));
      const affectedIds = new Set<string>([
        ...ctx.discountItem.givenDiscounts.map((d) => d.targetItemId),
        ...next.map((a) => a.targetItemId),
      ]);

      await tx.receiptItemDiscountAllocation.deleteMany({ where: { discountItemId } });
      if (next.length) {
        await tx.receiptItemDiscountAllocation.createMany({
          data: next.map((a) => ({
            receiptId,
            discountItemId,
            targetItemId: a.targetItemId,
            amount: a.amount.toFixed(2),
            source,
          })),
        });
      }

      const affectedList = [...affectedIds];
      await this.refreshNormalizedPrices(tx, affectedList);
      if (ctx.receipt.issuedAt && affectedList.length) {
        const settings = await this.priceSettings(tx);
        for (const itemId of affectedList) {
          await this.syncPriceWarning(itemId, ctx.receipt.issuedAt, actorId, settings, tx);
        }
        await this.inbox.reevaluateReceipt(receiptId, tx, actorId);
      }

      await this.audit.record(
        {
          actorId,
          entityType: 'receipt_item',
          entityId: discountItemId,
          action: next.length ? 'receipt_discount.allocate' : 'receipt_discount.clear',
          before: { allocations: previous },
          after: {
            allocations: next.map((a) => ({
              targetItemId: a.targetItemId,
              amount: a.amount.toFixed(2),
              source,
            })),
          },
        },
        tx,
      );
    });
    return this.get(receiptId, actorId);
  }

  async setDiscountAllocations(
    receiptId: string,
    discountItemId: string,
    dto: SetDiscountAllocationsDto,
    actorId: string,
  ) {
    return this.replaceDiscountAllocations(receiptId, discountItemId, actorId, 'MANUAL', (ctx) => {
      const check = validateManualAllocations(ctx.discountAbs, dto.allocations, ctx.availableByItem);
      if (!check.ok) {
        throw new BadRequestException({ error: 'INVALID_DISCOUNT_ALLOCATION', message: check.reason });
      }
      return check.allocations;
    });
  }

  async allocateDiscountProportionally(
    receiptId: string,
    discountItemId: string,
    dto: AllocateProportionalDiscountDto,
    actorId: string,
  ) {
    return this.replaceDiscountAllocations(receiptId, discountItemId, actorId, 'AUTO_PROPORTIONAL', (ctx) => {
      const filter = dto.targetItemIds?.length ? new Set(dto.targetItemIds.map((id) => id.toLowerCase())) : null;
      if (filter) {
        for (const id of filter) {
          if (!ctx.availableByItem.has(id)) {
            throw new BadRequestException({ error: 'INVALID_DISCOUNT_ALLOCATION', message: 'Target item not found on this receipt' });
          }
        }
      }
      const targets = [...ctx.availableByItem.entries()]
        .filter(([id, avail]) => avail.gt(0) && (!filter || filter.has(id)))
        .map(([id, availableNet]) => ({ id, availableNet }));
      if (!targets.length) {
        throw new BadRequestException({ error: 'INVALID_DISCOUNT_ALLOCATION', message: 'No eligible items available for discount allocation' });
      }
      return allocateProportionally(ctx.discountAbs, targets);
    });
  }

  async clearDiscountAllocations(receiptId: string, discountItemId: string, actorId: string) {
    return this.replaceDiscountAllocations(receiptId, discountItemId, actorId, 'MANUAL', () => []);
  }
}
