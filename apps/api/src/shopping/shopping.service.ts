import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/current-user.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { addCalendarDays } from '../events/event-recurrence.js';
import { EventsService } from '../events/events.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { effectiveLineTotal, normalizedPriceObservation } from '../receipts/price-observation.js';
import { bratislavaToday } from '../reporting/reporting.dto.js';
import {
  optimizeShoppingList,
  type OptimizerItemInput,
  type OptimizerPriceObservation,
} from './shopping-optimizer.js';
import type {
  CloneShoppingListDto,
  CreateShoppingListDto,
  CreateShoppingListItemDto,
  OptimizeShoppingListQueryDto,
  ShoppingListQueryDto,
  StartShoppingSessionDto,
  UpdateShoppingListDto,
  UpdateShoppingListItemDto,
} from './shopping.dto.js';

const DEFAULT_SHOP_SESSION_MINUTES = 90;

const itemInclude = {
  product: { select: { id: true, name: true, defaultUnit: true, categoryId: true } },
  productVariant: { select: { id: true, name: true, sizeAmount: true, sizeUnit: true } },
  preferredMerchant: { select: { id: true, name: true } },
  requestedBy: { select: { id: true, email: true, role: true, person: { select: { name: true } } } },
} satisfies Prisma.ShoppingListItemInclude;

type PopulatedItem = Prisma.ShoppingListItemGetPayload<{ include: typeof itemInclude }>;

const sessionInclude = {
  user: { select: { id: true, email: true, person: { select: { name: true } } } },
} satisfies Prisma.ShoppingSessionInclude;

const listInclude = {
  event: { select: { id: true, name: true, deletedAt: true } },
  items: { include: itemInclude, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] },
  sessions: { include: sessionInclude, orderBy: { expiresAt: 'desc' } },
} satisfies Prisma.ShoppingListInclude;

type PopulatedList = Prisma.ShoppingListGetPayload<{ include: typeof listInclude }>;

function serializeItem(item: PopulatedItem) {
  const label = item.product?.name ?? item.customName ?? '';
  return {
    id: item.id,
    listId: item.listId,
    label,
    productId: item.productId,
    productName: item.product?.name ?? null,
    productVariantId: item.productVariantId,
    variantName: item.productVariant?.name ?? null,
    customName: item.customName,
    quantity: new Decimal(item.quantity.toString()).toString(),
    unit: item.unit ?? item.product?.defaultUnit ?? null,
    note: item.note,
    status: item.status,
    preferredMerchantId: item.preferredMerchantId,
    preferredMerchantName: item.preferredMerchant?.name ?? null,
    purchasedReceiptItemId: item.purchasedReceiptItemId,
    requestedById: item.requestedById,
    requestedByName: item.requestedBy?.person?.name ?? item.requestedBy?.email ?? null,
    position: item.position,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

function serializeList(list: PopulatedList, viewerId?: string) {
  const activeEvent = list.event && list.event.deletedAt === null ? list.event : null;
  const pendingCount = list.items.filter((i) => i.status === 'PENDING').length;
  const checkedCount = list.items.filter((i) => i.status === 'CHECKED').length;
  const purchasedCount = list.items.filter((i) => i.status === 'PURCHASED').length;
  const nowMs = Date.now();
  const liveSessions = list.sessions.filter((s) => s.endedAt === null && s.expiresAt.getTime() > nowMs);
  const byUser = new Map<string, (typeof liveSessions)[number]>();
  for (const session of liveSessions) {
    if (!byUser.has(session.userId)) byUser.set(session.userId, session);
  }
  const activeShoppers = [...byUser.values()].map((s) => ({
    userId: s.userId,
    name: s.user.person?.name ?? s.user.email,
    expiresAt: s.expiresAt.toISOString(),
  }));
  const mine = viewerId ? byUser.get(viewerId) : undefined;
  return {
    id: list.id,
    name: list.name,
    status: list.status,
    isTemplate: list.isTemplate,
    eventId: activeEvent?.id ?? null,
    eventName: activeEvent?.name ?? null,
    createdById: list.createdById,
    itemCount: list.items.length,
    pendingCount,
    checkedCount,
    purchasedCount,
    myActiveSession: mine
      ? { id: mine.id, startedAt: mine.startedAt.toISOString(), expiresAt: mine.expiresAt.toISOString() }
      : null,
    activeShoppers,
    items: list.items.map(serializeItem),
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

function parsePositiveQuantity(raw?: string): Decimal {
  if (!raw) return new Decimal(1);
  const d = new Decimal(raw.replace(',', '.'));
  if (!d.isFinite() || d.lte(0)) {
    throw new BadRequestException({ error: 'INVALID_QUANTITY', message: 'Quantity must be greater than zero' });
  }
  return d;
}

@Injectable()
export class ShoppingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async list(actor: AuthUser, query: ShoppingListQueryDto) {
    const where: Prisma.ShoppingListWhereInput = {
      ...(actor.role === 'CHILD'
        ? { status: 'ACTIVE' }
        : query.status
          ? { status: query.status }
          : {}),
      ...(query.eventId ? { eventId: query.eventId } : {}),
    };
    const lists = await this.prisma.shoppingList.findMany({
      where,
      include: listInclude,
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
    });
    return lists.map((list) => serializeList(list, actor.id));
  }

  async get(id: string, actor: AuthUser) {
    const list = await this.prisma.shoppingList.findUnique({
      where: { id },
      include: listInclude,
    });
    if (!list) throw new NotFoundException();
    if (actor.role === 'CHILD' && list.status !== 'ACTIVE') {
      throw new ForbiddenException();
    }
    return serializeList(list, actor.id);
  }

  async startSession(listId: string, dto: StartShoppingSessionDto, actor: AuthUser) {
    const list = await this.prisma.shoppingList.findUnique({ where: { id: listId } });
    if (!list) throw new NotFoundException();
    if (list.status !== 'ACTIVE') {
      throw new BadRequestException({ error: 'SHOPPING_LIST_NOT_ACTIVE', message: 'Only active shopping lists can start a trip' });
    }
    const durationMinutes = dto.durationMinutes ?? DEFAULT_SHOP_SESSION_MINUTES;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + durationMinutes * 60_000);

    const session = await this.prisma.$transaction(async (tx) => {
      await tx.shoppingSession.updateMany({
        where: { listId, userId: actor.id, endedAt: null },
        data: { endedAt: now },
      });
      const created = await tx.shoppingSession.create({
        data: { listId, userId: actor.id, startedAt: now, expiresAt },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          entityType: 'shopping_session',
          entityId: created.id,
          action: 'shopping_session.start',
          after: { listId, expiresAt: expiresAt.toISOString() },
        },
        tx,
      );
      return created;
    });

    return {
      id: session.id,
      listId: session.listId,
      startedAt: session.startedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
    };
  }

  async endSession(listId: string, actorId: string): Promise<void> {
    const now = new Date();
    await this.prisma.shoppingSession.updateMany({
      where: { listId, userId: actorId, endedAt: null },
      data: { endedAt: now },
    });
  }

  async create(dto: CreateShoppingListDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.eventId) await this.events.requireActive(tx, dto.eventId);
      const created = await tx.shoppingList.create({
        data: {
          name: dto.name.trim(),
          isTemplate: dto.isTemplate ?? false,
          eventId: dto.eventId ?? null,
          createdById: actorId,
        },
        include: listInclude,
      });
      const view = serializeList(created);
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list',
          entityId: created.id,
          action: 'shopping_list.create',
          after: { id: view.id, name: view.name, eventId: view.eventId, isTemplate: view.isTemplate },
        },
        tx,
      );
      return view;
    });
  }

  async update(id: string, dto: UpdateShoppingListDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.shoppingList.findUnique({ where: { id }, include: listInclude });
      if (!before) throw new NotFoundException();
      if (dto.eventId) await this.events.requireActive(tx, dto.eventId);

      const updated = await tx.shoppingList.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.isTemplate !== undefined ? { isTemplate: dto.isTemplate } : {}),
          ...(dto.eventId !== undefined ? { eventId: dto.eventId } : {}),
        },
        include: listInclude,
      });
      const view = serializeList(updated);
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list',
          entityId: updated.id,
          action: 'shopping_list.update',
          before: { name: before.name, status: before.status, eventId: before.eventId, isTemplate: before.isTemplate },
          after: { name: view.name, status: view.status, eventId: view.eventId, isTemplate: view.isTemplate },
        },
        tx,
      );
      return view;
    });
  }

  async remove(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.shoppingList.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      await tx.shoppingList.delete({ where: { id } });
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list',
          entityId: id,
          action: 'shopping_list.delete',
          before: { id: before.id, name: before.name, eventId: before.eventId },
        },
        tx,
      );
    });
  }

  async clone(id: string, dto: CloneShoppingListDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const source = await tx.shoppingList.findUnique({
        where: { id },
        include: { items: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] } },
      });
      if (!source) throw new NotFoundException();
      const targetEventId = dto.eventId !== undefined ? dto.eventId : source.eventId;
      if (targetEventId) await this.events.requireActive(tx, targetEventId);

      const cloned = await tx.shoppingList.create({
        data: {
          name: dto.name?.trim() || `${source.name} (copy)`.slice(0, 120),
          status: 'ACTIVE',
          isTemplate: dto.isTemplate ?? false,
          eventId: targetEventId,
          createdById: actorId,
          items: {
            create: source.items.map((item, idx) => ({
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
        include: listInclude,
      });
      const view = serializeList(cloned);
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list',
          entityId: cloned.id,
          action: 'shopping_list.clone',
          after: { id: view.id, name: view.name, sourceListId: source.id, itemCount: view.itemCount },
        },
        tx,
      );
      return view;
    });
  }

  async seedFromEventHistory(listId: string, actorId: string) {
    const list = await this.prisma.shoppingList.findUnique({
      where: { id: listId },
      include: { items: { select: { productId: true, position: true } } },
    });
    if (!list) throw new NotFoundException();
    if (!list.eventId) {
      throw new BadRequestException({
        error: 'SHOPPING_LIST_NO_EVENT',
        message: 'Link this shopping list to an event first',
      });
    }

    const hist = await this.events.historicalItems(list.eventId, actorId);
    const existingProducts = new Set(list.items.map((i) => i.productId).filter(Boolean));
    let nextPos = list.items.reduce((max, i) => Math.max(max, i.position + 1), 0);

    const toCreate = hist.items.filter((h) => !existingProducts.has(h.productId));

    return this.prisma.$transaction(async (tx) => {
      for (const h of toCreate) {
        const qty = new Decimal(h.lastQuantity);
        await tx.shoppingListItem.create({
          data: {
            listId,
            productId: h.productId,
            productVariantId: h.productVariantId,
            quantity: qty.gt(0) ? qty.toFixed(3) : '1.000',
            unit: (h.unit as 'KG' | 'L' | 'PIECE' | null) ?? null,
            preferredMerchantId: h.lastMerchantId,
            status: 'PENDING',
            position: nextPos++,
          },
        });
      }
      const updated = await tx.shoppingList.findUniqueOrThrow({ where: { id: listId }, include: listInclude });
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list',
          entityId: listId,
          action: 'shopping_list.seed_from_event',
          after: { addedCount: toCreate.length, eventId: list.eventId },
        },
        tx,
      );
      return serializeList(updated);
    });
  }

  async addItem(listId: string, dto: CreateShoppingListItemDto, actor: AuthUser) {
    const customName = dto.customName?.trim() || null;
    if (!dto.productId && !customName) {
      throw new BadRequestException({
        error: 'SHOPPING_ITEM_NAME_REQUIRED',
        message: 'Choose a product or enter an item name',
      });
    }
    const quantity = parsePositiveQuantity(dto.quantity);

    const { view, listName } = await this.prisma.$transaction(async (tx) => {
      const list = await tx.shoppingList.findUnique({ where: { id: listId } });
      if (!list) throw new NotFoundException();
      if (actor.role === 'CHILD' && list.status !== 'ACTIVE') {
        throw new ForbiddenException();
      }
      if (dto.productId) {
        const product = await tx.product.findFirst({ where: { id: dto.productId, isActive: true } });
        if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
      }
      if (dto.productVariantId) {
        const variant = await tx.productVariant.findFirst({
          where: { id: dto.productVariantId, ...(dto.productId ? { productId: dto.productId } : {}) },
        });
        if (!variant) throw new NotFoundException('VARIANT_NOT_FOUND');
      }
      if (dto.preferredMerchantId) {
        const merchant = await tx.merchant.findUnique({ where: { id: dto.preferredMerchantId } });
        if (!merchant) throw new NotFoundException('MERCHANT_NOT_FOUND');
      }

      const isChild = actor.role === 'CHILD';
      let purchasedReceiptItemId: string | null = null;
      if (!isChild && dto.purchasedReceiptItemId) {
        const receiptItem = await tx.receiptItem.findUnique({
          where: { id: dto.purchasedReceiptItemId },
          select: { id: true, receipt: { select: { accountId: true } } },
        });
        if (!receiptItem) throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
        if (receiptItem.receipt.accountId) {
          this.access.requireRead(await this.access.scope(actor.id, tx), receiptItem.receipt.accountId);
        }
        purchasedReceiptItemId = receiptItem.id;
      }
      const status = isChild ? 'PENDING' : (dto.status ?? (purchasedReceiptItemId ? 'PURCHASED' : 'PENDING'));

      const maxPos = await tx.shoppingListItem.aggregate({
        where: { listId },
        _max: { position: true },
      });

      const created = await tx.shoppingListItem.create({
        data: {
          listId,
          productId: dto.productId ?? null,
          productVariantId: dto.productVariantId ?? null,
          customName,
          quantity: quantity.toFixed(3),
          unit: dto.unit ?? null,
          note: dto.note?.trim() || null,
          status,
          preferredMerchantId: dto.preferredMerchantId ?? null,
          purchasedReceiptItemId,
          requestedById: isChild ? actor.id : null,
          position: (maxPos._max.position ?? -1) + 1,
        },
        include: itemInclude,
      });

      await tx.shoppingList.update({ where: { id: listId }, data: { updatedAt: new Date() } });
      const serialized = serializeItem(created);
      await this.audit.record(
        {
          actorId: actor.id,
          entityType: 'shopping_list_item',
          entityId: created.id,
          action: 'shopping_list_item.create',
          after: { listId, label: serialized.label, productId: serialized.productId, quantity: serialized.quantity, status: serialized.status, requestedById: serialized.requestedById },
        },
        tx,
      );
      return { view: serialized, listName: list.name };
    });

    if (view.status === 'PENDING' && this.notifications) {
      void this.notifyActiveShoppers(listId, listName, view.id, view.label, actor.id);
    }
    return view;
  }

  private async notifyActiveShoppers(
    listId: string,
    listName: string,
    itemId: string,
    itemName: string,
    actorId: string,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const sessions = await this.prisma.shoppingSession.findMany({
        where: {
          listId,
          endedAt: null,
          expiresAt: { gt: new Date() },
          userId: { not: actorId },
        },
        select: { userId: true },
      });
      const shopperIds = [...new Set(sessions.map((s) => s.userId))];
      if (!shopperIds.length) return;

      const actorUser = await this.prisma.user.findUnique({
        where: { id: actorId },
        select: { email: true, person: { select: { name: true } } },
      });
      const actorName = actorUser?.person?.name ?? actorUser?.email ?? undefined;

      await this.notifications.notify({
        kind: 'SHOPPING_REQUEST',
        url: '/shopping',
        dedupeKey: `shopping-item:${itemId}`,
        recipientUserIds: shopperIds,
        excludeUserId: actorId,
        roles: ['ADMIN', 'ADULT', 'CHILD'],
        params: { listName, itemName, actorName },
      });
    } catch {
      // Notification failures must never affect shopping list updates.
    }
  }

  async updateItem(listId: string, itemId: string, dto: UpdateShoppingListItemDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.shoppingListItem.findFirst({
        where: { id: itemId, listId },
        include: itemInclude,
      });
      if (!before) throw new NotFoundException();

      const nextProductId = dto.productId !== undefined ? dto.productId : before.productId;
      const nextCustomName =
        dto.customName !== undefined ? dto.customName?.trim() || null : before.customName;
      if (!nextProductId && !nextCustomName) {
        throw new BadRequestException({
          error: 'SHOPPING_ITEM_NAME_REQUIRED',
          message: 'Choose a product or enter an item name',
        });
      }
      if (dto.productId) {
        const product = await tx.product.findFirst({ where: { id: dto.productId, isActive: true } });
        if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
      }
      const nextQuantity = dto.quantity !== undefined ? parsePositiveQuantity(dto.quantity) : null;

      const updated = await tx.shoppingListItem.update({
        where: { id: itemId },
        data: {
          ...(dto.productId !== undefined ? { productId: dto.productId } : {}),
          ...(dto.productVariantId !== undefined ? { productVariantId: dto.productVariantId } : {}),
          ...(dto.customName !== undefined ? { customName: nextCustomName } : {}),
          ...(nextQuantity ? { quantity: nextQuantity.toFixed(3) } : {}),
          ...(dto.unit !== undefined ? { unit: dto.unit } : {}),
          ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.preferredMerchantId !== undefined ? { preferredMerchantId: dto.preferredMerchantId } : {}),
        },
        include: itemInclude,
      });

      await tx.shoppingList.update({ where: { id: listId }, data: { updatedAt: new Date() } });
      const view = serializeItem(updated);
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list_item',
          entityId: updated.id,
          action: 'shopping_list_item.update',
          before: { status: before.status, quantity: before.quantity.toString() },
          after: { status: view.status, quantity: view.quantity },
        },
        tx,
      );
      return view;
    });
  }

  async removeItem(listId: string, itemId: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.shoppingListItem.findFirst({ where: { id: itemId, listId } });
      if (!before) throw new NotFoundException();
      await tx.shoppingListItem.delete({ where: { id: itemId } });
      await tx.shoppingList.update({ where: { id: listId }, data: { updatedAt: new Date() } });
      await this.audit.record(
        {
          actorId,
          entityType: 'shopping_list_item',
          entityId: itemId,
          action: 'shopping_list_item.delete',
          before: { listId, productId: before.productId, customName: before.customName },
        },
        tx,
      );
    });
  }

  async optimize(listId: string, query: OptimizeShoppingListQueryDto, actorId: string) {
    const lookbackDays = query.lookbackDays ?? 180;
    const asOfIso = query.asOf ?? bratislavaToday();
    const asOfDate = parseCalendarDate(asOfIso);
    if (!asOfDate) {
      throw new BadRequestException({ error: 'INVALID_DATE', message: 'Invalid asOf date' });
    }
    const sinceIso = addCalendarDays(asOfIso, -lookbackDays);
    const sinceDate = parseCalendarDate(sinceIso)!;

    return this.prisma.$transaction(
      async (tx) => {
        const { read } = await this.access.scope(actorId, tx);
        const list = await tx.shoppingList.findUnique({
          where: { id: listId },
          include: listInclude,
        });
        if (!list) throw new NotFoundException();

        const activeItems = list.items.filter((i) => i.status !== 'PURCHASED');
        const inputs: OptimizerItemInput[] = activeItems.map((i) => ({
          id: i.id,
          label: i.product?.name ?? i.customName ?? '',
          productId: i.productId,
          quantity: new Decimal(i.quantity.toString()),
          unit: i.unit ?? i.product?.defaultUnit ?? null,
        }));

        const productIds = [...new Set(inputs.map((i) => i.productId).filter((v): v is string => Boolean(v)))];
        if (!productIds.length) {
          return {
            listId,
            asOf: asOfIso,
            lookbackDays,
            ...optimizeShoppingList(inputs, []),
          };
        }

        // Gather latest post-Clubcard net receipt observations per (merchantId, productId, unit)
        const receiptRows = await tx.receiptItem.findMany({
          where: {
            kind: 'ITEM',
            productId: { in: productIds },
            receipt: {
              ...readableReceipts(read),
              merchantId: { not: null },
              occurredOn: { gte: sinceDate, lte: asOfDate },
            },
          },
          orderBy: [{ receipt: { occurredOn: 'desc' } }, { id: 'desc' }],
          select: {
            productId: true,
            rawName: true,
            quantity: true,
            totalPrice: true,
            reviewedTotalPrice: true,
            normalizedUnit: true,
            normalizedUnitPrice: true,
            productVariant: { select: { id: true, sizeAmount: true, sizeUnit: true } },
            product: { select: { defaultUnit: true } },
            receivedDiscounts: { select: { amount: true } },
            receipt: {
              select: {
                occurredOn: true,
                merchantId: true,
                merchant: { select: { id: true, name: true } },
              },
            },
          },
        });

        const observations: OptimizerPriceObservation[] = [];
        const seenLatest = new Set<string>();
        for (const row of receiptRows) {
          if (!row.productId || !row.receipt.merchant || !row.receipt.occurredOn) continue;
          const computed = normalizedPriceObservation(row, row.product?.defaultUnit ?? null);
          const unit = computed?.unit ?? row.normalizedUnit ?? row.product?.defaultUnit ?? null;
          let unitPrice: Decimal | null = computed
            ? computed.unitPrice
            : row.normalizedUnitPrice
              ? new Decimal(row.normalizedUnitPrice.toString())
              : null;
          if (!unitPrice) {
            const qty = new Decimal(row.quantity.toString());
            if (qty.gt(0)) {
              unitPrice = effectiveLineTotal(row).div(qty).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
            }
          }
          if (!unitPrice || unitPrice.lte(0)) continue;

          const dedupeKey = `${row.receipt.merchant.id}:${row.productId}:${unit ?? ''}`;
          if (seenLatest.has(dedupeKey)) continue;
          seenLatest.add(dedupeKey);

          observations.push({
            merchantId: row.receipt.merchant.id,
            merchantName: row.receipt.merchant.name,
            productId: row.productId,
            unit,
            unitPrice,
            source: 'RECEIPT',
            observedOn: row.receipt.occurredOn.toISOString().slice(0, 10),
          });
        }

        // Merge active promotional leaflet offers (validFrom <= asOfDate <= validTo)
        const promoRows = await tx.promotionalOffer.findMany({
          where: {
            productId: { in: productIds },
            validFrom: { lte: asOfDate },
            validTo: { gte: asOfDate },
          },
          select: {
            merchantId: true,
            productId: true,
            promoPrice: true,
            quantity: true,
            unit: true,
            normalizedUnit: true,
            normalizedUnitPrice: true,
            loyaltyProgram: true,
            validFrom: true,
            validTo: true,
            merchant: { select: { id: true, name: true } },
            product: { select: { defaultUnit: true } },
          },
        });

        for (const promo of promoRows) {
          if (!promo.productId) continue;
          const unit = promo.normalizedUnit ?? promo.unit ?? promo.product?.defaultUnit ?? null;
          let unitPrice: Decimal | null = promo.normalizedUnitPrice
            ? new Decimal(promo.normalizedUnitPrice.toString())
            : null;
          if (!unitPrice) {
            const qty = new Decimal(promo.quantity.toString());
            if (qty.gt(0)) {
              unitPrice = new Decimal(promo.promoPrice.toString())
                .div(qty)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
            }
          }
          if (!unitPrice || unitPrice.lte(0)) continue;

          observations.push({
            merchantId: promo.merchant.id,
            merchantName: promo.merchant.name,
            productId: promo.productId,
            unit,
            unitPrice,
            source: 'LEAFLET',
            observedOn: promo.validFrom.toISOString().slice(0, 10),
            validTo: promo.validTo.toISOString().slice(0, 10),
            loyaltyProgram: promo.loyaltyProgram,
          });
        }

        return {
          listId,
          asOf: asOfIso,
          lookbackDays,
          ...optimizeShoppingList(inputs, observations),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
