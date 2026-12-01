import { aiSuggestionsEnabled } from '../ai/ai-settings.js';
import { suggestionSchema } from '../ai/product-suggestion.js';
import { Decimal } from 'decimal.js';
import { normalizeName } from '../products/item-mappings.service.js';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import {
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  FailureReason,
  ReceiptBatchPauseReason,
} from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { EkasaBatchPaused } from './ekasa.client.js';
import type { BatchPhoto } from './receipt-batch-upload.js';
import type { ImportReceiptBatchDto } from './receipts.dto.js';
import { ReceiptsService } from './receipts.service.js';

type BatchRunResult = {
  failureReason?: FailureReason | null;
  pausedUntil?: Date;
};

@Injectable()
export class ReceiptBatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptsService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
  ) {}

  async create(
    photos: BatchPhoto[],
    payment: ImportReceiptBatchDto,
    actorId: string,
  ) {
    await this.receipts.validateImportOptions(payment, actorId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const batch = await tx.receiptImportBatch.create({
          data: {
            accountId: payment.accountId.toLowerCase(),
            paymentInstrumentId: payment.paymentInstrumentId?.toLowerCase() ?? null,
            payerPersonId: payment.payerPersonId?.toLowerCase() ?? null,
            beneficiaryId: payment.beneficiaryId?.toLowerCase() ?? null,
            affectsBalance: payment.affectsBalance,
            importedBy: actorId,
          },
          select: { id: true },
        });
        const itemIds = photos.length
          ? await this.storePhotos(tx, batch.id, photos, actorId)
          : [];
        await this.audit.record(
          {
            actorId,
            entityType: 'receipt_import_batch',
            entityId: batch.id,
            action: 'receipt_batch.create',
            after: {
              accountId: payment.accountId,
              paymentInstrumentId: payment.paymentInstrumentId ?? null,
              payerPersonId: payment.payerPersonId ?? null,
              beneficiaryId: payment.beneficiaryId ?? null,
              affectsBalance: payment.affectsBalance ?? null,
              fileCount: photos.length,
            },
          },
          tx,
        );
        return { id: batch.id, itemIds };
      });
    } catch {
      // A database exception can contain the uploaded file names or QR identifiers.
      throw new ServiceUnavailableException();
    }
  }

  async upload(id: string, photos: BatchPhoto[], actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize uploads for the same job even when they reach different API instances.
        const [batch] = await tx.$queryRaw<
          { accountId: string; paymentInstrumentId: string | null; payerPersonId: string | null; beneficiaryId: string | null }[]
        >`
          SELECT account_id AS "accountId", payment_instrument_id AS "paymentInstrumentId",
                 payer_person_id AS "payerPersonId", beneficiary_id AS "beneficiaryId"
          FROM receipt_import_batches
          WHERE id = ${id}::uuid AND imported_by = ${actorId}::uuid AND expected_count IS NULL
          FOR UPDATE
        `;
        if (!batch) throw new NotFoundException();
        const attached = await tx.receiptImportBatchItem.findFirst({
          where: { batchId: id },
          select: { id: true },
        });
        if (attached) return { id, itemIds: [] };

        await this.receipts.validateImportOptions(
          {
            accountId: batch.accountId,
            paymentInstrumentId: batch.paymentInstrumentId ?? undefined,
            payerPersonId: batch.payerPersonId ?? undefined,
            beneficiaryId: batch.beneficiaryId ?? undefined,
          },
          actorId, tx,
        );
        const itemIds = await this.storePhotos(tx, id, photos, actorId);
        await this.audit.record(
          {
            actorId,
            entityType: 'receipt_import_batch',
            entityId: id,
            action: 'receipt_batch.upload',
            after: { fileCount: photos.length },
          },
          tx,
        );
        return { id, itemIds };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException();
    }
  }

  private async storePhotos(
    tx: Prisma.TransactionClient,
    batchId: string,
    photos: BatchPhoto[],
    actorId: string,
  ) {
    const items = await tx.receiptImportBatchItem.createManyAndReturn({
      data: photos.map((photo, index) => ({
        batchId,
        position: index + 1,
        fileName: photo.fileName,
        ...('uid' in photo
          ? { status: 'QUEUED' as const, uid: photo.uid }
          : { status: 'FAILED' as const, failureReason: photo.failureReason }),
      })),
      select: {
        id: true,
        position: true,
        fileName: true,
        status: true,
        failureReason: true,
      },
    });
    const unreadable = items.filter((item) => item.status === 'FAILED');
    if (unreadable.length) {
      await tx.inboxItem.createMany({
        data: unreadable.map((item) => ({
          type: 'UNREADABLE_QR',
          entityType: 'UPLOAD_FILE',
          entityId: item.id,
          payload: {
            fileName: item.fileName,
            reason: item.failureReason,
            uploadedBy: actorId,
          },
        })),
      });
    }
    return items
      .filter((item) => item.status === 'QUEUED')
      .sort((a, b) => a.position - b.position)
      .map((item) => item.id);
  }

  async history(actorId: string) {
    const { read } = await this.access.scope(actorId);
    const batches = await this.prisma.receiptImportBatch.findMany({
      where: { importedBy: actorId, ...readableReceipts(read) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: {
        id: true,
        createdAt: true,
        expectedCount: true, submittedAt: true,
        items: { where: { status: 'QUEUED' }, take: 1, select: { id: true } },
        _count: { select: { items: true } },
      },
    });
    return batches.map(({ id, createdAt, _count, expectedCount, submittedAt, items }) => ({
      jobId: id, createdAt, total: expectedCount ?? _count.items,
      status: expectedCount !== null && !submittedAt ? 'UPLOAD_INCOMPLETE' :
        items.length ? 'PROCESSING' : _count.items ? 'COMPLETED' : 'AWAITING_UPLOAD',
    }));
  }

  async get(id: string, actorId: string) {
    const { read, write } = await this.access.scope(actorId);
    const batch = await this.prisma.receiptImportBatch.findFirst({
      where: { id, importedBy: actorId, ...readableReceipts(read) },
      select: {
        id: true,
        createdAt: true, expectedCount: true, submittedAt: true, submissionKey: true,
        affectsBalance: true, accountId: true, beneficiaryId: true,
        account: { select: { openingDate: true } },
        items: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            position: true,
            fileName: true,
            status: true,
            failureReason: true,
            pauseReason: true, resumeAt: true, originalReceiptId: true, duplicateOfPosition: true,
            receipt: { select: {
              id: true, accountId: true, status: true, occurredOn: true,
              account: { select: { openingDate: true } },
              duplicateOf: { select: { id: true, accountId: true } },
            } },
          },
        },
      },
    });
    if (!batch) throw new NotFoundException();

    const safeToClose = Boolean(batch.submittedAt);
    const draft = batch.expectedCount !== null && !safeToClose;
    const originalIds = batch.items.flatMap((item) => item.originalReceiptId ? [item.originalReceiptId] : []);
    const originals = await this.prisma.receipt.findMany({
      where: { id: { in: originalIds }, ...readableReceipts(read) }, select: { id: true },
    });
    const readableOriginals = new Set(originals.map(({ id }) => id));
    const byPosition = new Map(batch.items.map((item) => [item.position, item.receipt]));
    const canRead = (accountId: string | null) => !accountId || read.includes(accountId);
    const visibleItems = batch.items.map(({ originalReceiptId, duplicateOfPosition, ...item }) => {
      const row = item.receipt;
      const earlier = duplicateOfPosition && byPosition.get(duplicateOfPosition);
      const duplicate = row?.duplicateOf || earlier;
      return {
        ...item,
        originalReceiptId: duplicate && canRead(duplicate.accountId) ? duplicate.id :
          originalReceiptId && readableOriginals.has(originalReceiptId) ? originalReceiptId : null,
        receipt: row && canRead(row.accountId) ? row : null,
      };
    });
    const failed = visibleItems.filter((item) => item.status === 'FAILED');
    const inbox = failed.length
      ? await this.prisma.inboxItem.findMany({
          where: {
            OR: [
              {
                type: 'FAILED_IMPORT',
                entityId: {
                  in: failed.flatMap((item) =>
                    item.receipt ? [item.receipt.id] : [],
                  ),
                },
              },
              {
                type: 'UNREADABLE_QR',
                entityId: {
                  in: failed
                    .filter((item) => !item.receipt)
                    .map((item) => item.id),
                },
              },
            ],
          },
          select: { id: true, entityId: true, status: true },
        })
      : [];
    const inboxByEntity = new Map(
      inbox.map(({ entityId, ...item }) => [entityId, item]),
    );
    const counts = {
      pending: 0,
      imported: 0,
      failed: 0,
      duplicates: 0,
      notFound: 0,
    };
    const now = new Date();
    const pauses: { resumeAt: Date; reason: ReceiptBatchPauseReason }[] = [];
    const openingDates = { before: 0, since: 0, unavailable: 0, unassigned: 0 };
    let fullyReviewed = 0;
    const items = visibleItems.map(
      ({ receipt, resumeAt, pauseReason, ...item }) => {
        switch (item.status) {
          case 'QUEUED':
            counts.pending++;
            break;
          case 'IMPORTED':
            counts.imported++;
            break;
          case 'FAILED':
            counts.failed++;
            break;
          case 'DUPLICATE':
            counts.duplicates++;
            break;
        }
        const opening = receipt?.account?.openingDate ?? batch.account?.openingDate;
        if (!receipt?.occurredOn) openingDates.unavailable++;
        else if (!opening) openingDates.unassigned++;
        else if (receipt.occurredOn < opening) openingDates.before++;
        else openingDates.since++;
        if (item.status === 'IMPORTED' && receipt?.status === 'PROCESSED') fullyReviewed++;
        if (item.failureReason === 'FS_NOT_FOUND') counts.notFound++;
        if (resumeAt && pauseReason && resumeAt > now) {
          pauses.push({ resumeAt, reason: pauseReason });
        }
        return {
          ...item,
          receiptId: receipt?.id ?? null,
          date: receipt?.occurredOn?.toISOString().slice(0, 10) ?? null,
          inboxItem: inboxByEntity.get(receipt?.id ?? item.id) ?? null,
        };
      },
    );
    const pause =
      counts.pending === pauses.length
        ? (pauses.sort(
            (a, b) => a.resumeAt.getTime() - b.resumeAt.getTime(),
          )[0] ?? null)
        : null;
    const status = draft ? 'UPLOAD_INCOMPLETE' :
      items.length === 0
        ? 'AWAITING_UPLOAD'
        : counts.pending === 0
          ? 'COMPLETED'
          : pause
            ? 'PAUSED'
            : 'PROCESSING';
    return {
      jobId: batch.id,
      createdAt: batch.createdAt,
      status,
      total: batch.expectedCount ?? items.length,
      safeToClose,
      openingDates,
      fullyReviewed,
      affectsBalance: batch.affectsBalance,
      draft: draft ? {
        submissionKey: batch.submissionKey,
        accountId: batch.accountId, beneficiaryId: batch.beneficiaryId,
        savedPositions: items.map(({ position }) => position),
      } : null,
      counts,
      pause,
      items: draft ? [] : items,
      decisions: draft ? [] : await this.decisions(id, write),
    };
  }

  private async decisions(batchId: string, write: string[]) {
    const lines = await this.prisma.receiptItem.findMany({
      where: { kind: 'ITEM', productId: null, receipt: { batchItem: { batchId }, ...readableReceipts(write) } },
      select: {
        id: true, rawName: true, totalPrice: true, reviewedTotalPrice: true,
        receipt: { select: { merchant: { select: { id: true, name: true } } } },
      },
    });
    const ids = lines.map(({ id }) => id);
    if (!ids.length) return [];
    const [pending, suggestions] = await Promise.all([
      this.receipts.openProductDecisions(ids, this.prisma),
      aiSuggestionsEnabled(this.prisma).then((enabled) => enabled ? this.prisma.inboxItem.findMany({
        where: { entityId: { in: ids }, type: 'AI_SUGGESTION', status: 'OPEN' },
      }) : []),
    ]);
    const proposed = suggestions.flatMap((item) => {
      const result = suggestionSchema.safeParse(item.payload);
      return result.success ? [{ item, product: result.data }] : [];
    });
    const products = new Map((await this.prisma.product.findMany({
      where: { id: { in: proposed.flatMap(({ product }) => product.productId ? [product.productId] : []) } },
      select: { id: true, name: true },
    })).map(({ id, name }) => [id, name]));
    const ready = new Map(proposed.map(({ item, product }) => [item.entityId, {
      id: item.id, confidence: product.confidence,
      name: product.productId ? products.get(product.productId) ?? '' : product.productName ?? '',
    }]));
    const groups = new Map<string, {
      itemId: string; name: string; shop: string | null; count: number; amount: Decimal;
      suggestion?: { id: string; confidence: number; name: string };
    }>();
    for (const line of lines) {
      if (!pending.has(line.id)) continue;
      const merchant = line.receipt.merchant;
      const key = JSON.stringify([merchant?.id, normalizeName(line.rawName)]);
      const group = groups.get(key) ?? { itemId: line.id, name: line.rawName, shop: merchant?.name ?? null, count: 0, amount: new Decimal(0) };
      group.count++;
      const suggestion = ready.get(line.id);
      if (suggestion?.name && (!group.suggestion || suggestion.confidence > group.suggestion.confidence)) {
        group.suggestion = suggestion;
        group.itemId = line.id;
      }
      group.amount = group.amount.plus((line.reviewedTotalPrice ?? line.totalPrice).toString());
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((a, b) => b.count - a.count || b.amount.comparedTo(a.amount) || a.name.localeCompare(b.name))
      .map((group) => ({ ...group, amount: group.amount.toFixed(2), coverage: group.count / pending.size }));
  }

  async dueItems() {
    return this.prisma.receiptImportBatchItem.findMany({
      where: {
        status: 'QUEUED',
        batch: { OR: [{ expectedCount: null }, { submittedAt: { not: null } }] },
        OR: [{ resumeAt: null }, { resumeAt: { lte: new Date() } }],
      },
      orderBy: [{ batchId: 'asc' }, { position: 'asc' }],
      select: { id: true },
      take: 500,
    });
  }

  async process(
    itemId: string,
    options: { signal: AbortSignal; retry: boolean },
  ): Promise<BatchRunResult> {
    const item = await this.prisma.receiptImportBatchItem.findUnique({
      where: { id: itemId },
      include: {
        batch: {
          select: {
            accountId: true,
            paymentInstrumentId: true,
            payerPersonId: true,
            beneficiaryId: true,
            importedBy: true,
            affectsBalance: true,
            expectedCount: true,
            submittedAt: true,
          },
        },
      },
    });
    if (!item || item.status !== 'QUEUED' || !item.uid || (item.batch.expectedCount !== null && !item.batch.submittedAt)) return {};
    if (item.resumeAt && item.resumeAt > new Date())
      return { pausedUntil: item.resumeAt };

    const payment = {
      accountId: item.batch.accountId ?? undefined,
      paymentInstrumentId: item.batch.paymentInstrumentId ?? undefined,
      payerPersonId: item.batch.payerPersonId ?? undefined,
      beneficiaryId: item.batch.beneficiaryId ?? undefined,
      affectsBalance: item.batch.affectsBalance ?? undefined,
    };
    try {
      const failureReason = await this.receipts.importBatchItem(
        item.id,
        item.uid,
        payment,
        item.batch.importedBy,
        options,
      );
      return { failureReason };
    } catch (error) {
      if (error instanceof EkasaBatchPaused) {
        await this.prisma.receiptImportBatchItem.updateMany({
          where: { id: item.id, status: 'QUEUED' },
          data: { resumeAt: error.resumeAt, pauseReason: error.reason },
        });
        return { pausedUntil: error.resumeAt };
      }
      if (options.retry) throw error;
      await this.receipts.failBatchItem(item.id);
      return { failureReason: 'UNKNOWN_ERROR' };
    }
  }
}
