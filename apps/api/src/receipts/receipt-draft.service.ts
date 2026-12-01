import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { sanitizeFileName } from './image-qr.js';
import type { BatchPhoto } from './receipt-batch-upload.js';
import type { AppendReceiptDraftDto, CreateReceiptDraftDto } from './receipt-draft.dto.js';
import { ReceiptsService } from './receipts.service.js';

type Position = { position: number; fileName: string; uid?: string; failureReason?: string };

const canonical = {
  status: { not: 'DUPLICATE' }, confirmedSeparate: false,
} satisfies Prisma.ReceiptWhereInput;

@Injectable()
export class ReceiptDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly receipts: ReceiptsService,
  ) {}

  async inspect(codes: string[]) {
    const existing = await this.prisma.receipt.findMany({
      where: { uid: { in: [...new Set(codes.map((code) => code.toUpperCase()))] }, ...canonical },
      select: { uid: true },
    });
    return { existing: existing.map(({ uid }) => uid), ...await this.receipts.lookupStatus() };
  }

  async start(dto: CreateReceiptDraftDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const submissionKey = dto.submissionKey.toLowerCase();
      const accountId = dto.accountId?.toLowerCase() ?? null;
      const beneficiaryId = dto.beneficiaryId?.toLowerCase() ?? null;
      await this.access.lockAccounts(tx, [accountId]);
      await this.receipts.validateImportOptions(dto, actorId, tx);
      const batch = await tx.receiptImportBatch.upsert({
        where: { importedBy_submissionKey: { importedBy: actorId, submissionKey } },
        create: {
          submissionKey, accountId, beneficiaryId, importedBy: actorId,
          expectedCount: dto.expectedCount, affectsBalance: dto.affectsBalance,
        },
        update: {},
      });
      if (batch.expectedCount !== dto.expectedCount || batch.accountId !== accountId ||
        batch.beneficiaryId !== beneficiaryId || batch.affectsBalance !== dto.affectsBalance) {
        throw new ConflictException('BATCH_DRAFT_CHANGED');
      }
      return { jobId: batch.id, safeToClose: Boolean(batch.submittedAt) };
    });
  }

  private async lockDraft(id: string, actorId: string, tx: Prisma.TransactionClient) {
    await tx.$queryRaw`
      SELECT id FROM receipt_import_batches WHERE id = ${id}::uuid AND imported_by = ${actorId}::uuid FOR UPDATE
    `;
    const batch = await tx.receiptImportBatch.findFirst({ where: { id, importedBy: actorId, expectedCount: { not: null } } });
    if (!batch?.expectedCount) throw new NotFoundException();
    await this.access.lockAccounts(tx, [batch.accountId]);
    this.access.requireWrite(await this.access.scope(actorId, tx), batch.accountId);
    return { ...batch, expectedCount: batch.expectedCount };
  }

  async append(id: string, dto: AppendReceiptDraftDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockDraft(id, actorId, tx);
      if (batch.submittedAt) return { jobId: id, safeToClose: true };
      const previous = await tx.receiptImportBatchItem.findMany({ where: { batchId: id } });
      const byPosition = new Map<number, Position>(previous.map((row) => [
        row.position, { ...row, uid: row.uid ?? undefined, failureReason: row.failureReason ?? undefined },
      ]));
      const rows: Position[] = [];
      for (const input of [...dto.positions].sort((a, b) => a.position - b.position)) {
        const duplicate = input.duplicateOfPosition;
        if (input.position > batch.expectedCount || (duplicate && (input.code || duplicate >= input.position))) {
          throw new BadRequestException('INVALID_BATCH_POSITION');
        }
        const uid = duplicate ? byPosition.get(duplicate)?.uid : input.code?.toUpperCase();
        if (duplicate && !uid) throw new ConflictException('UNKNOWN_BATCH_POSITION');
        const row = { position: input.position, fileName: sanitizeFileName(input.fileName), uid, failureReason: uid ? undefined : 'QR_NOT_FOUND' };
        const saved = byPosition.get(row.position);
        if (saved) {
          if (row.fileName !== saved.fileName || row.uid !== saved.uid || row.failureReason !== saved.failureReason) {
            throw new ConflictException('BATCH_POSITION_CHANGED');
          }
          continue;
        }
        byPosition.set(row.position, row);
        rows.push(row);
      }
      if (rows.length) await this.storePositions(id, rows, tx);
      return { jobId: id, stored: byPosition.size, expectedCount: batch.expectedCount, safeToClose: false };
    });
  }

  async storePhoto(id: string, position: number, photo: BatchPhoto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockDraft(id, actorId, tx);
      if (position < 1 || position > batch.expectedCount) throw new BadRequestException('INVALID_BATCH_POSITION');
      if (batch.submittedAt) return { jobId: id, safeToClose: true };
      const row = await tx.receiptImportBatchItem.findUnique({ where: { batchId_position: { batchId: id, position } } });
      const uid = 'uid' in photo ? photo.uid : undefined;
      const failureReason = 'failureReason' in photo ? photo.failureReason : undefined;
      if (row) {
        if (row.fileName !== photo.fileName || row.uid !== (uid ?? null) || row.failureReason !== (failureReason ?? null)) {
          throw new ConflictException('BATCH_POSITION_CHANGED');
        }
      } else await this.storePositions(id, [{ position, fileName: photo.fileName, uid, failureReason }], tx);
      return { jobId: id, safeToClose: false };
    });
  }

  private storePositions(id: string, rows: Position[], tx: Prisma.TransactionClient) {
    return tx.receiptImportBatchItem.createMany({
      data: rows.map((row) => ({ ...row, batchId: id, status: row.uid ? 'QUEUED' : 'FAILED' })),
    });
  }

  async finalize(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockDraft(id, actorId, tx);
      if (batch.submittedAt) return { jobId: id, safeToClose: true, itemIds: [] };
      const rows = await tx.receiptImportBatchItem.findMany({ where: { batchId: id }, orderBy: { position: 'asc' } });
      if (rows.length !== batch.expectedCount || rows.some((row, index) => row.position !== index + 1 || (!row.uid && !row.failureReason))) {
        throw new ConflictException('BATCH_UPLOAD_INCOMPLETE');
      }
      const codes = [...new Set(rows.flatMap((row) => row.uid ? [row.uid] : []))];
      const existing = await tx.receipt.findMany({ where: { uid: { in: codes }, ...canonical }, select: { id: true, uid: true } });
      const imported = new Map(existing.map((row) => [row.uid, row.id]));
      const seen = new Map<string, number>();
      const itemIds = [];
      const duplicates: { id: string; originalReceiptId?: string; duplicateOfPosition?: number }[] = [];
      const unreadable: Prisma.InboxItemCreateManyInput[] = [];
      for (const row of rows) {
        if (!row.uid) {
          unreadable.push({
            type: 'UNREADABLE_QR', entityType: 'UPLOAD_FILE', entityId: row.id,
            payload: { fileName: row.fileName, reason: row.failureReason, uploadedBy: actorId },
          });
          continue;
        }
        const originalReceiptId = imported.get(row.uid);
        const duplicateOfPosition = seen.get(row.uid);
        if (originalReceiptId || duplicateOfPosition) {
          duplicates.push({ id: row.id, originalReceiptId, duplicateOfPosition });
          continue;
        }
        seen.set(row.uid, row.position);
        itemIds.push(row.id);
      }
      if (duplicates.length) {
        const values = Prisma.join(duplicates.map((row) => Prisma.sql`(${row.id}::uuid, ${row.originalReceiptId ?? null}::uuid, ${row.duplicateOfPosition ?? null}::integer)`));
        await tx.$executeRaw`
          UPDATE receipt_import_batch_items AS item
          SET status = 'DUPLICATE', uid = NULL, original_receipt_id = resolved.original,
              duplicate_of_position = resolved.position
          FROM (VALUES ${values}) AS resolved(id, original, position)
          WHERE item.id = resolved.id
        `;
      }
      if (unreadable.length) await tx.inboxItem.createMany({ data: unreadable, skipDuplicates: true });
      await tx.receiptImportBatch.update({ where: { id }, data: { submittedAt: new Date() } });
      await this.audit.record({
        actorId, entityType: 'receipt_import_batch', entityId: id, action: 'receipt_batch.submit',
        after: { accountId: batch.accountId, expectedCount: batch.expectedCount, affectsBalance: batch.affectsBalance,
          queued: itemIds.length, duplicates: duplicates.length, unreadable: unreadable.length },
      }, tx);
      return { jobId: id, safeToClose: true, itemIds };
    });
  }

  async changeImpact(id: string, value: boolean, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM receipt_import_batches WHERE id = ${id}::uuid AND imported_by = ${actorId}::uuid FOR UPDATE
      `;
      const batch = await tx.receiptImportBatch.findFirst({ where: { id, importedBy: actorId } });
      if (!batch) throw new NotFoundException();
      if (await tx.receiptImportBatchItem.count({ where: { batchId: id, status: 'QUEUED' } }) ||
        (batch.expectedCount !== null && !batch.submittedAt)) throw new ConflictException('BATCH_UPLOAD_INCOMPLETE');
      await tx.$queryRaw`
        SELECT r.id FROM receipts r JOIN receipt_import_batch_items i ON i.id = r.batch_item_id
        WHERE i.batch_id = ${id}::uuid ORDER BY r.id FOR UPDATE OF r
      `;
      const receipts = await tx.receipt.findMany({
        where: { batchItem: { batchId: id }, status: { in: ['PROCESSED', 'NEEDS_REVIEW'] } },
        select: { id: true, accountId: true, affectsBalance: true, transaction: { select: { id: true } } },
      });
      await this.access.lockAccounts(tx, [batch.accountId, ...receipts.map((r) => r.accountId)]);
      const scope = await this.access.scope(actorId, tx);
      for (const accountId of [batch.accountId, ...receipts.map((r) => r.accountId)]) this.access.requireWrite(scope, accountId);
      await tx.receipt.updateMany({ where: { id: { in: receipts.map(({ id }) => id) }, ...readableReceipts(scope.write) }, data: { affectsBalance: value } });
      const transactions = receipts.flatMap((r) => r.transaction ? [r.transaction.id] : []);
      await tx.transaction.updateMany({ where: { id: { in: transactions } }, data: { affectsBalance: value } });
      await tx.receiptImportBatch.update({ where: { id }, data: { affectsBalance: value } });
      await this.audit.record({
        actorId, entityType: 'receipt_import_batch', entityId: id, action: 'receipt_batch.balance_impact',
        before: { accountId: batch.accountId, affectsBalance: batch.affectsBalance },
        after: { accountId: batch.accountId, affectsBalance: value, receipts: receipts.length, transactions: transactions.length },
      }, tx);
      return { jobId: id, affectsBalance: value };
    }, { timeout: 20_000 });
  }
}
