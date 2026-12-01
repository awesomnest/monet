import { randomUUID } from 'node:crypto';
import { AccountAccessService, fullyReadableTransactions, readableReceipts } from '../accounts/account-access.service.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../audit/audit.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { bratislavaToday } from '../reporting/reporting.dto.js';
import { type Event, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { effectiveLineTotal } from '../receipts/price-observation.js';
import { TagsService } from '../tags/tags.service.js';
import { toMoneyString } from '../transactions/money.js';
import {
  computeFollowingOccurrence,
  computeUpcomingOccurrence,
  parseIsoParts,
  type SeriesEventSnapshot,
} from './event-recurrence.js';
import type {
  CreateEventDto,
  CreateNextOccurrenceDto,
  UpcomingEventsQueryDto,
  UpdateEventDto,
} from './events.dto.js';

const dateString = (value: Date | null) =>
  value?.toISOString().slice(0, 10) ?? null;

const eventView = (row: Event) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  budget: row.budget === null ? null : toMoneyString(row.budget),
  startDate: dateString(row.startDate),
  endDate: dateString(row.endDate),
  recurrence: row.recurrence,
  dateRule: row.dateRule,
  recurrenceMonth: row.recurrenceMonth,
  recurrenceDay: row.recurrenceDay,
  easterOffsetDays: row.easterOffsetDays,
  leadDays: row.leadDays,
  seriesId: row.seriesId,
  occurrenceYear: row.occurrenceYear,
  occurrenceMonth: row.occurrenceMonth,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const toSnapshot = (row: Event): SeriesEventSnapshot => ({
  id: row.id,
  name: row.name,
  seriesId: row.seriesId,
  startDate: dateString(row.startDate),
  endDate: dateString(row.endDate),
  recurrence: row.recurrence,
  dateRule: row.dateRule,
  recurrenceMonth: row.recurrenceMonth,
  recurrenceDay: row.recurrenceDay,
  easterOffsetDays: row.easterOffsetDays,
  leadDays: row.leadDays,
  occurrenceYear: row.occurrenceYear,
  occurrenceMonth: row.occurrenceMonth,
});

export const eventReference = {
  event: { select: { name: true, deletedAt: true } },
} as const;

export function eventAssignmentView(row: {
  eventId: string | null;
  event: { name: string; deletedAt: Date | null } | null;
}) {
  const active = row.event?.deletedAt === null;
  return {
    eventId: active ? row.eventId : null,
    eventName: active ? (row.event?.name ?? null) : null,
  };
}

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly tags: TagsService,
  ) {}

  async list(actorId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const { read } = await this.access.scope(actorId, tx);
        const events = await tx.event.findMany({
          where: { deletedAt: null },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        });
        if (!events.length) return [];
        const ids = events.map(({ id }) => id);
        const [items, transactions, tags] = await Promise.all([
          tx.receiptItem.findMany({
            where: { eventId: { in: ids }, receipt: readableReceipts(read) },
            select: {
              eventId: true,
              totalPrice: true,
              reviewedTotalPrice: true,
              receivedDiscounts: { select: { amount: true } },
              givenDiscounts: { select: { amount: true } },
            },
          }),
          tx.transaction.groupBy({
            by: ['eventId'],
            where: {
              eventId: { in: ids },
              ...fullyReadableTransactions(read),
              type: 'EXPENSE',
              receiptId: null,
              deletedAt: null,
            },
            _sum: { amountEur: true },
          }),
          this.tags.forTargets(tx, 'EVENT', ids),
        ]);
        const itemTotals = new Map<string, Decimal>();
        for (const item of items) {
          if (!item.eventId) continue;
          let net = new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString());
          for (const d of item.receivedDiscounts) net = net.minus(d.amount.toString());
          for (const d of item.givenDiscounts) net = net.plus(d.amount.toString());
          itemTotals.set(item.eventId, (itemTotals.get(item.eventId) ?? new Decimal(0)).plus(net));
        }
        const transactionTotals = new Map(
          transactions.map((entry) => [
            entry.eventId,
            entry._sum.amountEur?.toString() ?? '0',
          ]),
        );
        return events.map((event) => ({
          ...eventView(event),
          spentAmount: (itemTotals.get(event.id) ?? new Decimal(0))
            .plus(transactionTotals.get(event.id) ?? '0')
            .toFixed(2),
          tags: tags.get(event.id) ?? [],
        }));
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  options() {
    return this.prisma.event.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async upcoming(actorId: string, query: UpcomingEventsQueryDto) {
    const todayIso = query.asOf ?? bratislavaToday();
    if (!parseCalendarDate(todayIso)) {
      throw new BadRequestException({ error: 'EVENT_INVALID_DATES', message: 'Invalid asOf date' });
    }
    const includeAll = query.includeAll === 'true';

    return this.prisma.$transaction(
      async (tx) => {
        const { read } = await this.access.scope(actorId, tx);
        const recurring = await tx.event.findMany({
          where: { deletedAt: null, recurrence: { not: 'NONE' } },
          orderBy: [{ occurrenceYear: 'desc' }, { occurrenceMonth: 'desc' }, { startDate: 'desc' }, { createdAt: 'desc' }],
        });
        if (!recurring.length) return { asOf: todayIso, items: [] };

        const bySeries = new Map<string, Event[]>();
        for (const ev of recurring) {
          const key = ev.seriesId ?? ev.id;
          const list = bySeries.get(key) ?? [];
          list.push(ev);
          bySeries.set(key, list);
        }

        const allEventIds = recurring.map((e) => e.id);
        const historicalLinks = await tx.receiptItem.findMany({
          where: {
            eventId: { in: allEventIds },
            kind: 'ITEM',
            productId: { not: null },
            receipt: readableReceipts(read),
          },
          select: { eventId: true, productId: true },
        });
        const eventToSeries = new Map<string, string>();
        for (const ev of recurring) eventToSeries.set(ev.id, ev.seriesId ?? ev.id);
        const productsBySeries = new Map<string, Set<string>>();
        for (const row of historicalLinks) {
          if (!row.eventId || !row.productId) continue;
          const sid = eventToSeries.get(row.eventId);
          if (!sid) continue;
          const set = productsBySeries.get(sid) ?? new Set<string>();
          set.add(row.productId);
          productsBySeries.set(sid, set);
        }

        const items = [];
        for (const [seriesKey, members] of bySeries.entries()) {
          const canonical = members[0]!;
          const computed = computeUpcomingOccurrence(toSnapshot(canonical), todayIso);
          if (!computed) continue;
          if (!includeAll && !computed.isInLeadWindow) continue;

          const existing = members.find(
            (m) =>
              m.occurrenceYear === computed.occurrenceYear &&
              (canonical.recurrence === 'YEARLY' || m.occurrenceMonth === computed.occurrenceMonth),
          );

          items.push({
            seriesId: canonical.seriesId ?? seriesKey,
            sourceEventId: canonical.id,
            sourceEventName: canonical.name,
            existingEventId: existing?.id ?? null,
            existingEventName: existing?.name ?? null,
            recurrence: canonical.recurrence,
            dateRule: canonical.dateRule,
            leadDays: canonical.leadDays,
            targetDate: computed.targetDate,
            planningStartsOn: computed.planningStartsOn,
            daysUntil: computed.daysUntil,
            isInLeadWindow: computed.isInLeadWindow,
            occurrenceYear: computed.occurrenceYear,
            occurrenceMonth: computed.occurrenceMonth,
            suggestedName: computed.suggestedName,
            historicalProductCount: productsBySeries.get(seriesKey)?.size ?? 0,
          });
        }

        items.sort((a, b) => a.daysUntil - b.daysUntil || a.sourceEventName.localeCompare(b.sourceEventName));
        return { asOf: todayIso, items };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async historicalItems(id: string, actorId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const { read } = await this.access.scope(actorId, tx);
        const event = await tx.event.findUnique({ where: { id, deletedAt: null } });
        if (!event) throw new NotFoundException();

        const seriesEvents = event.seriesId
          ? await tx.event.findMany({
              where: { seriesId: event.seriesId, deletedAt: null },
              select: { id: true, name: true },
            })
          : [{ id: event.id, name: event.name }];
        const seriesIds = seriesEvents.map((e) => e.id);
        const eventNameById = new Map(seriesEvents.map((e) => [e.id, e.name]));

        const rows = await tx.receiptItem.findMany({
          where: {
            eventId: { in: seriesIds },
            kind: 'ITEM',
            productId: { not: null },
            receipt: readableReceipts(read),
          },
          orderBy: [{ receipt: { occurredOn: 'desc' } }, { id: 'desc' }],
          select: {
            id: true,
            eventId: true,
            productId: true,
            productVariantId: true,
            quantity: true,
            totalPrice: true,
            reviewedTotalPrice: true,
            normalizedUnit: true,
            normalizedUnitPrice: true,
            receivedDiscounts: { select: { amount: true } },
            product: {
              select: {
                name: true,
                categoryId: true,
                defaultUnit: true,
                category: { select: { nameEn: true, nameSk: true } },
              },
            },
            receipt: {
              select: {
                occurredOn: true,
                merchantId: true,
                merchant: { select: { name: true } },
              },
            },
          },
        });

        const grouped = new Map<
          string,
          {
            productId: string;
            productName: string;
            productVariantId: string | null;
            categoryId: string | null;
            categoryNameEn: string | null;
            categoryNameSk: string | null;
            unit: string | null;
            purchaseCount: number;
            lastPurchasedOn: string | null;
            lastQuantity: string;
            lastTotalPrice: string;
            lastNormalizedUnitPrice: string | null;
            lastMerchantId: string | null;
            lastMerchantName: string | null;
            occurrenceNames: Set<string>;
          }
        >();

        for (const row of rows) {
          if (!row.productId || !row.product) continue;
          const unit = row.normalizedUnit ?? row.product.defaultUnit ?? null;
          const key = `${row.productId}:${unit ?? ''}`;
          const evName = row.eventId ? (eventNameById.get(row.eventId) ?? null) : null;
          const netTotal = effectiveLineTotal(row);
          const existing = grouped.get(key);
          if (!existing) {
            grouped.set(key, {
              productId: row.productId,
              productName: row.product.name,
              productVariantId: row.productVariantId,
              categoryId: row.product.categoryId,
              categoryNameEn: row.product.category?.nameEn ?? null,
              categoryNameSk: row.product.category?.nameSk ?? null,
              unit,
              purchaseCount: 1,
              lastPurchasedOn: dateString(row.receipt.occurredOn),
              lastQuantity: new Decimal(row.quantity.toString()).toString(),
              lastTotalPrice: netTotal.toFixed(2),
              lastNormalizedUnitPrice: row.normalizedUnitPrice?.toFixed(4) ?? null,
              lastMerchantId: row.receipt.merchantId,
              lastMerchantName: row.receipt.merchant?.name ?? null,
              occurrenceNames: new Set(evName ? [evName] : []),
            });
          } else {
            existing.purchaseCount += 1;
            if (evName) existing.occurrenceNames.add(evName);
          }
        }

        const items = [...grouped.values()]
          .map((g) => ({
            ...g,
            occurrenceNames: [...g.occurrenceNames],
          }))
          .sort(
            (a, b) =>
              b.purchaseCount - a.purchaseCount ||
              (b.lastPurchasedOn ?? '').localeCompare(a.lastPurchasedOn ?? '') ||
              a.productName.localeCompare(b.productName),
          );

        return {
          eventId: event.id,
          seriesId: event.seriesId,
          occurrenceCount: seriesEvents.length,
          items,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async createNextOccurrence(id: string, dto: CreateNextOccurrenceDto, actorId: string) {
    const todayIso = dto.asOf ?? bratislavaToday();
    if (!parseCalendarDate(todayIso)) {
      throw new BadRequestException({ error: 'EVENT_INVALID_DATES', message: 'Invalid asOf date' });
    }

    return this.prisma.$transaction(async (tx) => {
      const source = await tx.event.findUnique({ where: { id, deletedAt: null } });
      if (!source) throw new NotFoundException();
      if (source.recurrence === 'NONE') {
        throw new BadRequestException({
          error: 'EVENT_NOT_RECURRING',
          message: 'Only recurring events can generate a next occurrence',
        });
      }

      const seriesId = source.seriesId ?? randomUUID();
      if (!source.seriesId) {
        await tx.event.update({ where: { id: source.id }, data: { seriesId } });
      }

      const next = computeFollowingOccurrence(toSnapshot({ ...source, seriesId }), todayIso);
      if (!next) {
        throw new BadRequestException({
          error: 'EVENT_NOT_RECURRING',
          message: 'Unable to compute next occurrence',
        });
      }

      const startDateIso = dto.startDate !== undefined ? dto.startDate : next.suggestedStartDate;
      const endDateIso = dto.endDate !== undefined ? dto.endDate : next.suggestedEndDate;
      const startDate = startDateIso ? parseCalendarDate(startDateIso) : null;
      const endDate = endDateIso ? parseCalendarDate(endDateIso) : null;
      if (
        (startDateIso && !startDate) ||
        (endDateIso && !endDate) ||
        (startDate && endDate && startDate > endDate)
      ) {
        throw new BadRequestException({
          error: 'EVENT_INVALID_DATES',
          message: 'Enter valid dates with the end on or after the start',
        });
      }

      const existingDuplicate = await tx.event.findFirst({
        where: {
          seriesId,
          deletedAt: null,
          occurrenceYear: next.occurrenceYear,
          ...(source.recurrence === 'MONTHLY' ? { occurrenceMonth: next.occurrenceMonth } : {}),
        },
        select: { id: true },
      });
      if (existingDuplicate) {
        throw new ConflictException({
          error: 'EVENT_OCCURRENCE_EXISTS',
          message: 'An occurrence for this period already exists',
          existingEventId: existingDuplicate.id,
        });
      }

      const sourceTagsMap = await this.tags.forTargets(tx, 'EVENT', [source.id]);
      const sourceTagIds = (sourceTagsMap.get(source.id) ?? []).map((t) => t.id);

      const created = await tx.event.create({
        data: {
          name: dto.name?.trim() || next.suggestedName,
          description: source.description,
          budget: dto.budget !== undefined ? (dto.budget?.replace(',', '.') ?? null) : source.budget,
          startDate,
          endDate,
          recurrence: source.recurrence,
          dateRule: source.dateRule,
          recurrenceMonth: source.recurrenceMonth,
          recurrenceDay: source.recurrenceDay,
          easterOffsetDays: source.easterOffsetDays,
          leadDays: source.leadDays,
          seriesId,
          occurrenceYear: next.occurrenceYear,
          occurrenceMonth: next.occurrenceMonth,
        },
      });

      const { tags } = await this.tags.replace(tx, 'EVENT', created.id, sourceTagIds, actorId);

      const clonedShoppingListIds: string[] = [];
      if (dto.cloneShoppingList !== false) {
        const sourceLists = await tx.shoppingList.findMany({
          where: { eventId: source.id },
          include: { items: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } },
          orderBy: { createdAt: 'asc' },
        });
        for (const srcList of sourceLists) {
          const clonedList = await tx.shoppingList.create({
            data: {
              name: srcList.name.includes(String(source.occurrenceYear ?? '')) && source.occurrenceYear
                ? srcList.name.replace(String(source.occurrenceYear), String(next.occurrenceYear)).slice(0, 120)
                : `${created.name} — ${srcList.name}`.slice(0, 120),
              status: 'ACTIVE',
              isTemplate: false,
              eventId: created.id,
              createdById: actorId,
              items: {
                create: srcList.items.map((item, idx) => ({
                  productId: item.productId,
                  productVariantId: item.productVariantId,
                  customName: item.customName,
                  quantity: item.quantity,
                  unit: item.unit,
                  note: item.note,
                  status: 'PENDING',
                  preferredMerchantId: item.preferredMerchantId,
                  position: idx,
                })),
              },
            },
            select: { id: true },
          });
          clonedShoppingListIds.push(clonedList.id);
        }
      }

      const after = eventView(created);
      await this.audit.record(
        {
          actorId,
          entityType: 'event',
          entityId: created.id,
          action: 'event.create_occurrence',
          after: { ...after, sourceEventId: source.id, clonedShoppingListIds },
        },
        tx,
      );
      return { ...after, tags, clonedShoppingListIds };
    });
  }

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const { read } = await this.access.scope(actorId, tx);
        const event = await tx.event.findUnique({
          where: { id, deletedAt: null },
        });
        if (!event) throw new NotFoundException();
        const [items, transactions, tags] = await Promise.all([
          tx.receiptItem.findMany({
            where: { eventId: id, receipt: readableReceipts(read) },
            orderBy: [
              { receipt: { occurredOn: 'desc' } },
              { receiptId: 'asc' },
              { position: 'asc' },
            ],
            select: {
              id: true,
              rawName: true,
              totalPrice: true,
              reviewedTotalPrice: true,
              receivedDiscounts: { select: { amount: true } },
              givenDiscounts: { select: { amount: true } },
              receiptId: true,
              receipt: { select: { occurredOn: true } },
            },
          }),
          tx.transaction.findMany({
            where: { eventId: id, deletedAt: null, receiptId: null, ...fullyReadableTransactions(read) },
            orderBy: [{ occurredOn: 'desc' }, { id: 'asc' }],
            select: {
              id: true,
              occurredOn: true,
              type: true,
              description: true,
              amountEur: true,
            },
          }),
          this.tags.forTargets(tx, 'EVENT', [event.id]),
        ]);
        let spent = new Decimal(0);
        for (const item of items) {
          let net = new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString());
          for (const d of item.receivedDiscounts) net = net.minus(d.amount.toString());
          for (const d of item.givenDiscounts) net = net.plus(d.amount.toString());
          spent = spent.plus(net);
        }
        for (const entry of transactions)
          if (entry.type === 'EXPENSE')
            spent = spent.plus(entry.amountEur.toString());
        return {
          ...eventView(event),
          spentAmount: spent.toFixed(2),
          tags: tags.get(event.id) ?? [],
          receiptItems: items.map((item) => {
            let net = new Decimal((item.reviewedTotalPrice ?? item.totalPrice).toString());
            for (const d of item.receivedDiscounts) net = net.minus(d.amount.toString());
            for (const d of item.givenDiscounts) net = net.plus(d.amount.toString());
            return {
              id: item.id,
              rawName: item.rawName,
              totalPrice: net.toFixed(2),
              receiptId: item.receiptId,
              occurredOn: dateString(item.receipt.occurredOn),
            };
          }),
          transactions: transactions.map((entry) => ({
            ...entry,
            occurredOn: dateString(entry.occurredOn),
            amountEur: toMoneyString(entry.amountEur),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async create(dto: CreateEventDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.event.create({ data: this.fields(dto) });
      const after = eventView(event);
      const { tags } = await this.tags.replace(
        tx,
        'EVENT',
        event.id,
        dto.tagIds,
        actorId,
      );
      await this.audit.record(
        {
          actorId,
          entityType: 'event',
          entityId: event.id,
          action: 'event.create',
          after,
        },
        tx,
      );
      return { ...after, tags };
    });
  }

  async update(id: string, dto: UpdateEventDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await tx.event.findUnique({
          where: { id, deletedAt: null },
        });
        if (!before) throw new NotFoundException();
        if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt))
          throw new ConflictException();
        const event = await tx.event.update({
          where: { id, deletedAt: null, updatedAt: before.updatedAt },
          data: {
            ...this.fields(dto, before),
            updatedAt: new Date(
              Math.max(Date.now(), before.updatedAt.getTime() + 1),
            ),
          },
        });
        const after = eventView(event);
        const { tags } = await this.tags.replace(
          tx,
          'EVENT',
          event.id,
          dto.tagIds,
          actorId,
        );
        await this.audit.record(
          {
            actorId,
            entityType: 'event',
            entityId: event.id,
            action: 'event.update',
            before: eventView(before),
            after,
          },
          tx,
        );
        return { ...after, tags };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      )
        throw new ConflictException();
      throw error;
    }
  }

  async remove(id: string, actorId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.event.findUnique({
          where: { id, deletedAt: null },
        });
        if (!before) throw new NotFoundException();
        const event = await tx.event.update({
          where: { id, deletedAt: null, updatedAt: before.updatedAt },
          data: { deletedAt: new Date() },
        });
        await this.audit.record(
          {
            actorId,
            entityType: 'event',
            entityId: event.id,
            action: 'event.delete',
            before: eventView(before),
            after: { ...eventView(event), deletedAt: event.deletedAt },
          },
          tx,
        );
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      )
        throw new ConflictException();
      throw error;
    }
  }

  /** A new assignment must see an active event through the caller's commit. */
  async requireActive(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM events WHERE id = ${id}::uuid AND deleted_at IS NULL FOR SHARE
    `;
    if (!rows.length) throw new NotFoundException();
  }

  private fields(dto: CreateEventDto, existing?: Event) {
    const startDate = dto.startDate ? parseCalendarDate(dto.startDate) : null;
    const endDate = dto.endDate ? parseCalendarDate(dto.endDate) : null;
    if (
      (dto.startDate && !startDate) ||
      (dto.endDate && !endDate) ||
      (startDate && endDate && startDate > endDate)
    ) {
      throw new BadRequestException({
        error: 'EVENT_INVALID_DATES',
        message: 'Enter valid dates with the end on or after the start',
      });
    }

    const startParts = dto.startDate ? parseIsoParts(dto.startDate) : null;
    const recurrence = dto.recurrence ?? existing?.recurrence ?? 'NONE';
    const rawDateRule = dto.dateRule ?? existing?.dateRule ?? 'FIXED_DATE';
    const dateRule = recurrence === 'YEARLY' ? rawDateRule : 'FIXED_DATE';
    const leadDays = dto.leadDays ?? existing?.leadDays ?? 30;

    let recurrenceMonth: number | null = null;
    let recurrenceDay: number | null = null;
    let easterOffsetDays: number | null = null;
    let seriesId: string | null = dto.seriesId !== undefined ? dto.seriesId : (existing?.seriesId ?? null);
    let occurrenceYear: number | null =
      dto.occurrenceYear !== undefined ? dto.occurrenceYear : (existing?.occurrenceYear ?? null);
    let occurrenceMonth: number | null =
      dto.occurrenceMonth !== undefined ? dto.occurrenceMonth : (existing?.occurrenceMonth ?? null);

    if (recurrence === 'YEARLY') {
      seriesId = seriesId ?? randomUUID();
      if (dateRule === 'EASTER') {
        easterOffsetDays = dto.easterOffsetDays ?? existing?.easterOffsetDays ?? 0;
      } else {
        recurrenceMonth =
          dto.recurrenceMonth ??
          startParts?.month ??
          existing?.recurrenceMonth ??
          null;
        recurrenceDay =
          dto.recurrenceDay ??
          startParts?.day ??
          existing?.recurrenceDay ??
          null;
        if (recurrenceMonth === null || recurrenceDay === null) {
          throw new BadRequestException({
            error: 'EVENT_INVALID_RECURRENCE',
            message: 'Yearly fixed-date events require a month and day (or start date)',
          });
        }
      }
      if (occurrenceYear === null && startParts) occurrenceYear = startParts.year;
      occurrenceMonth = null;
    } else if (recurrence === 'MONTHLY') {
      seriesId = seriesId ?? randomUUID();
      recurrenceDay =
        dto.recurrenceDay ??
        startParts?.day ??
        existing?.recurrenceDay ??
        null;
      if (recurrenceDay === null) {
        throw new BadRequestException({
          error: 'EVENT_INVALID_RECURRENCE',
          message: 'Monthly events require a day of month (or start date)',
        });
      }
      if (occurrenceYear === null && startParts) occurrenceYear = startParts.year;
      if (occurrenceMonth === null && startParts) occurrenceMonth = startParts.month;
    }

    return {
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
      budget: dto.budget?.replace(',', '.') ?? null,
      startDate,
      endDate,
      recurrence,
      dateRule,
      recurrenceMonth,
      recurrenceDay,
      easterOffsetDays,
      leadDays,
      seriesId,
      occurrenceYear,
      occurrenceMonth,
    };
  }
}
