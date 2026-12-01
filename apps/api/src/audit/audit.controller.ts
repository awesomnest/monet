import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import type { AuditLog, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { Roles } from '../auth/auth.guard.js';
import { redact } from './audit.service.js';

export class AuditQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 50;
  @IsOptional() @IsString() @MaxLength(50) entityType?: string;
  @IsOptional() @IsString() @MaxLength(64) entityId?: string;
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) to?: string;
}

@Controller('audit-logs')
@Roles('ADMIN')
export class AuditController {
  constructor(private readonly prisma: PrismaService, private readonly access: AccountAccessService) {}

  @Get()
  async list(@Query() q: AuditQueryDto, @CurrentUser() actor: AuthUser) {
    if (q.from && q.to && q.from > q.to) throw new BadRequestException();
    const where = {
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      actorId: q.actorId,
      createdAt: {
        gte: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined,
        lte: q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined,
      },
    };
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actor.id, db);
      const [rows, total] = await Promise.all([
        db.auditLog.findMany({
          where,
          orderBy: { id: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        db.auditLog.count({ where }),
      ]);
      return {
        page: q.page,
        pageSize: q.pageSize,
        total,
        items: await Promise.all(rows.map(async (row) => {
          const visible = await this.canRead(row, read, db);
          return {
            ...row, id: row.id.toString(),
            entityId: visible ? row.entityId : null,
            before: visible ? redact(row.before) ?? null : null,
            after: visible ? redact(row.after) ?? null : null,
          };
        })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async canRead(row: AuditLog, read: string[], db: Prisma.TransactionClient) {
    const object = (value: Prisma.JsonValue) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const snapshots = [object(row.before), object(row.after)];
    const id = row.entityId;
    for (const snapshot of snapshots) {
      for (const accountId of [snapshot.accountId, snapshot.toAccountId]) {
        if (typeof accountId === 'string' && !read.includes(accountId)) return false;
      }
    }
    if (!id) return true;
    if (row.entityType === 'account') return read.includes(id);
    const receiptIds = new Set(snapshots.flatMap((snapshot) =>
      [snapshot.receiptId, snapshot.duplicateOfReceiptId].filter((value): value is string => typeof value === 'string'),
    ));
    for (const snapshot of snapshots) {
      if (snapshot.type !== 'PRICE_WARNING') continue;
      const payload = object(snapshot.payload ?? null);
      if (Array.isArray(payload.historyReceiptIds)) {
        for (const receiptId of payload.historyReceiptIds) {
          if (typeof receiptId === 'string') receiptIds.add(receiptId);
        }
      } else if (typeof payload.productId === 'string' && await db.receiptItem.count({
        where: { productId: payload.productId, receipt: { accountId: { not: null, notIn: read } } },
      })) return false;
    }
    const referenced = row.entityType === 'inbox_item' || row.entityType === 'tag_assignment'
      ? snapshots.map((snapshot) => ({
        type: typeof snapshot.entityType === 'string' ? snapshot.entityType.toLowerCase() : '',
        id: row.entityType === 'tag_assignment' ? id : typeof snapshot.entityId === 'string' ? snapshot.entityId : '',
      }))
      : [{ type: row.entityType, id }];
    for (const target of referenced) {
      if (!target.id) continue;
      if (target.type === 'receipt') receiptIds.add(target.id);
      if (target.type === 'receipt_item') {
        const item = await db.receiptItem.findUnique({ where: { id: target.id }, select: { receiptId: true } });
        if (item) receiptIds.add(item.receiptId);
        else if (!receiptIds.size) return false;
      }
      if (target.type === 'transaction') {
        const transaction = await db.transaction.findUnique({
          where: { id: target.id }, select: { accountId: true, toAccountId: true },
        });
        if (transaction && (!read.includes(transaction.accountId) || (transaction.toAccountId && !read.includes(transaction.toAccountId)))) return false;
      }
      if (target.type === 'receipt_import_batch' || target.type === 'upload_file') {
        const batch = target.type === 'receipt_import_batch'
          ? await db.receiptImportBatch.findUnique({ where: { id: target.id }, select: { accountId: true } })
          : (await db.receiptImportBatchItem.findUnique({ where: { id: target.id }, select: { batch: { select: { accountId: true } } } }))?.batch;
        if (batch?.accountId && !read.includes(batch.accountId)) return false;
      }
    }
    if (!receiptIds.size) return true;
    const receipts = await db.receipt.findMany({
      where: { id: { in: [...receiptIds] } }, select: { accountId: true, duplicateOf: { select: { accountId: true } } },
    });
    return receipts.every((receipt) => [receipt.accountId, receipt.duplicateOf?.accountId].every((id) => !id || read.includes(id)));
  }
}
