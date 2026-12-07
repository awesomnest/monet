import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountAccessService, fullyReadableTransactions, readableReceipts } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { advanceRecurringDate, diffCalendarDays } from '../recurring/recurring-schedule.js';
import type { GlobalSearchQueryDto, UpdateReceiptItemWarrantyDto, WarrantyListQueryDto } from './search.dto.js';

const EXPIRING_SOON_DAYS = 60;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
  ) {}

  async search(query: GlobalSearchQueryDto, actorId: string) {
    const q = query.q.trim();
    const limit = query.limit ?? 5;
    if (!q) {
      return { transactions: [], receipts: [], receiptItems: [], merchants: [], events: [], tags: [] };
    }

    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);

      const [transactions, receipts, receiptItems, merchants, events, tags] = await Promise.all([
        scope.read.length
          ? db.transaction.findMany({
              where: {
                deletedAt: null,
                ...fullyReadableTransactions(scope.read),
                OR: [
                  { description: { contains: q, mode: 'insensitive' } },
                  { merchant: { name: { contains: q, mode: 'insensitive' } } },
                ],
              },
              select: {
                id: true,
                type: true,
                occurredOn: true,
                amount: true,
                currency: true,
                description: true,
                merchant: { select: { name: true } },
                account: { select: { name: true } },
              },
              orderBy: [{ occurredOn: 'desc' }],
              take: limit,
            })
          : [],
        db.receipt.findMany({
          where: {
            ...readableReceipts(scope.read),
            OR: [
              { uid: { contains: q, mode: 'insensitive' } },
              { merchant: { name: { contains: q, mode: 'insensitive' } } },
            ],
          },
          select: {
            id: true,
            uid: true,
            occurredOn: true,
            totalAmount: true,
            currency: true,
            merchant: { select: { name: true } },
          },
          orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
          take: limit,
        }),
        db.receiptItem.findMany({
          where: {
            receipt: readableReceipts(scope.read),
            OR: [
              { rawName: { contains: q, mode: 'insensitive' } },
              { product: { name: { contains: q, mode: 'insensitive' } } },
              { warrantyNote: { contains: q, mode: 'insensitive' } },
            ],
          },
          select: {
            id: true,
            receiptId: true,
            rawName: true,
            totalPrice: true,
            warrantyUntil: true,
            product: { select: { id: true, name: true } },
            receipt: { select: { occurredOn: true, currency: true, merchant: { select: { name: true } } } },
          },
          orderBy: [{ receipt: { occurredOn: 'desc' } }],
          take: limit,
        }),
        db.merchant.findMany({
          where: {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { ico: { contains: q, mode: 'insensitive' } },
            ],
          },
          select: { id: true, name: true, ico: true },
          orderBy: [{ name: 'asc' }],
          take: limit,
        }),
        db.event.findMany({
          where: {
            deletedAt: null,
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
            ],
          },
          select: { id: true, name: true, startDate: true, endDate: true },
          orderBy: [{ startDate: 'desc' }, { name: 'asc' }],
          take: limit,
        }),
        db.tag.findMany({
          where: {
            deletedAt: null,
            name: { contains: q, mode: 'insensitive' },
          },
          select: { id: true, name: true },
          orderBy: [{ name: 'asc' }],
          take: limit,
        }),
      ]);

      return {
        transactions: transactions.map((t) => ({
          id: t.id,
          type: t.type,
          occurredOn: isoDate(t.occurredOn),
          amount: t.amount.toFixed(2),
          currency: t.currency,
          description: t.description,
          merchantName: t.merchant?.name ?? null,
          accountName: t.account.name,
        })),
        receipts: receipts.map((r) => ({
          id: r.id,
          uid: r.uid,
          occurredOn: r.occurredOn ? isoDate(r.occurredOn) : null,
          totalAmount: r.totalAmount ? r.totalAmount.toFixed(2) : null,
          currency: r.currency,
          merchantName: r.merchant?.name ?? null,
        })),
        receiptItems: receiptItems.map((i) => ({
          id: i.id,
          receiptId: i.receiptId,
          rawName: i.rawName,
          productId: i.product?.id ?? null,
          productName: i.product?.name ?? null,
          totalPrice: i.totalPrice.toFixed(2),
          currency: i.receipt.currency,
          occurredOn: i.receipt.occurredOn ? isoDate(i.receipt.occurredOn) : null,
          merchantName: i.receipt.merchant?.name ?? null,
          warrantyUntil: i.warrantyUntil ? isoDate(i.warrantyUntil) : null,
        })),
        merchants,
        events: events.map((e) => ({
          id: e.id,
          name: e.name,
          startDate: e.startDate ? isoDate(e.startDate) : null,
          endDate: e.endDate ? isoDate(e.endDate) : null,
        })),
        tags,
      };
    });
  }

  async listWarranties(query: WarrantyListQueryDto, actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    const filter = query.status ?? 'all';
    const scope = await this.access.scope(actorId);

    const rows = await this.prisma.receiptItem.findMany({
      where: {
        warrantyUntil: { not: null },
        receipt: readableReceipts(scope.read),
      },
      select: {
        id: true,
        receiptId: true,
        rawName: true,
        totalPrice: true,
        warrantyMonths: true,
        warrantyUntil: true,
        warrantyNote: true,
        product: { select: { id: true, name: true } },
        receipt: {
          select: {
            uid: true,
            occurredOn: true,
            currency: true,
            merchant: { select: { name: true } },
          },
        },
      },
      orderBy: [{ warrantyUntil: 'asc' }],
    });

    const items = rows
      .map((row) => {
        const untilIso = isoDate(row.warrantyUntil!);
        const daysRemaining = diffCalendarDays(todayIso, untilIso);
        const status =
          daysRemaining < 0
            ? ('EXPIRED' as const)
            : daysRemaining <= EXPIRING_SOON_DAYS
              ? ('EXPIRING_SOON' as const)
              : ('ACTIVE' as const);
        return {
          id: row.id,
          receiptId: row.receiptId,
          receiptUid: row.receipt.uid,
          occurredOn: row.receipt.occurredOn ? isoDate(row.receipt.occurredOn) : null,
          merchantName: row.receipt.merchant?.name ?? null,
          rawName: row.rawName,
          productId: row.product?.id ?? null,
          productName: row.product?.name ?? null,
          totalPrice: row.totalPrice.toFixed(2),
          currency: row.receipt.currency,
          warrantyMonths: row.warrantyMonths,
          warrantyUntil: untilIso,
          warrantyNote: row.warrantyNote,
          daysRemaining,
          status,
        };
      })
      .filter((item) => {
        if (filter === 'active') return item.status !== 'EXPIRED';
        if (filter === 'expiring') return item.status === 'EXPIRING_SOON';
        if (filter === 'expired') return item.status === 'EXPIRED';
        return true;
      });

    return { items };
  }

  async updateItemWarranty(itemId: string, dto: UpdateReceiptItemWarrantyDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.receiptItem.findFirst({
        where: { id: itemId.toLowerCase() },
        include: { receipt: { select: { id: true, accountId: true, occurredOn: true, createdAt: true } } },
      });
      if (!item) throw new NotFoundException();

      const scope = await this.access.scope(actorId, tx);
      if (item.receipt.accountId) {
        this.access.requireWrite(scope, item.receipt.accountId);
      }

      const warrantyMonths = dto.warrantyMonths !== undefined ? dto.warrantyMonths : item.warrantyMonths;
      const warrantyNote = dto.warrantyNote !== undefined ? (dto.warrantyNote?.trim() || null) : item.warrantyNote;

      let warrantyUntil: Date | null;
      if (dto.warrantyUntil !== undefined) {
        warrantyUntil = dto.warrantyUntil ? parseCalendarDate(dto.warrantyUntil) : null;
        if (dto.warrantyUntil && !warrantyUntil) throw new BadRequestException();
      } else if (dto.warrantyMonths !== undefined) {
        if (dto.warrantyMonths === null) {
          warrantyUntil = null;
        } else {
          const baseIso = isoDate(item.receipt.occurredOn ?? item.receipt.createdAt);
          const computedIso = advanceRecurringDate(baseIso, 'MONTHLY', dto.warrantyMonths);
          warrantyUntil = parseCalendarDate(computedIso);
        }
      } else {
        warrantyUntil = item.warrantyUntil;
      }

      const before = {
        warrantyMonths: item.warrantyMonths,
        warrantyUntil: item.warrantyUntil ? isoDate(item.warrantyUntil) : null,
        warrantyNote: item.warrantyNote,
      };
      const updated = await tx.receiptItem.update({
        where: { id: item.id },
        data: { warrantyMonths, warrantyUntil, warrantyNote },
      });
      const after = {
        warrantyMonths: updated.warrantyMonths,
        warrantyUntil: updated.warrantyUntil ? isoDate(updated.warrantyUntil) : null,
        warrantyNote: updated.warrantyNote,
      };
      await this.audit.record(
        {
          actorId,
          entityType: 'receipt_item',
          entityId: updated.id,
          action: 'receipt_item.warranty.update',
          before,
          after,
        },
        tx,
      );
      return { id: updated.id, receiptId: updated.receiptId, ...after };
    });
  }
}
