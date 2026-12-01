import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { NormalizedUnit, PriceAlertDirection, PriceAlertRuleKind } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import type {
  CreatePriceAlertRuleDto,
  PriceAlertRulesQueryDto,
  PriceAlertTriggersQueryDto,
  UpdatePriceAlertRuleDto,
} from './price-alerts.dto.js';

const ruleInclude = {
  product: { select: { id: true, name: true, defaultUnit: true, brand: { select: { name: true } } } },
  category: { select: { id: true, nameEn: true, nameSk: true } },
} satisfies Prisma.PriceAlertRuleInclude;

type RuleWithRelations = Prisma.PriceAlertRuleGetPayload<{ include: typeof ruleInclude }>;

@Injectable()
export class PriceAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccountAccessService,
  ) {}

  private view(rule: RuleWithRelations) {
    return {
      id: rule.id,
      kind: rule.kind,
      productId: rule.productId,
      categoryId: rule.categoryId,
      unit: rule.unit,
      targetUnitPrice: rule.targetUnitPrice ? rule.targetUnitPrice.toFixed(4) : null,
      thresholdPercent: rule.thresholdPercent,
      direction: rule.direction,
      isActive: rule.isActive,
      product: rule.product
        ? {
            id: rule.product.id,
            name: rule.product.name,
            brandName: rule.product.brand?.name ?? null,
            defaultUnit: rule.product.defaultUnit,
          }
        : null,
      category: rule.category
        ? { id: rule.category.id, nameEn: rule.category.nameEn, nameSk: rule.category.nameSk }
        : null,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    };
  }

  private normalizeFields(input: {
    kind: PriceAlertRuleKind;
    unit?: NormalizedUnit | null;
    targetUnitPrice?: string | null;
    thresholdPercent?: number | null;
    direction?: PriceAlertDirection | null;
  }) {
    if (input.kind === 'MAX_PRICE' || input.kind === 'MIN_PRICE') {
      if (!input.unit || !input.targetUnitPrice) {
        throw new BadRequestException({
          error: 'INVALID_PRICE_ALERT_RULE',
          message: 'Target price rules require unit and positive targetUnitPrice',
        });
      }
      const parsed = new Decimal(input.targetUnitPrice.replace(',', '.')).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      if (!parsed.gt(0)) {
        throw new BadRequestException({
          error: 'INVALID_PRICE_ALERT_RULE',
          message: 'targetUnitPrice must be positive',
        });
      }
      return {
        kind: input.kind,
        unit: input.unit,
        targetUnitPrice: parsed.toFixed(4),
        thresholdPercent: null,
        direction: null,
      };
    }

    if (input.kind === 'PERCENT_CHANGE') {
      if (input.thresholdPercent === undefined || input.thresholdPercent === null || !input.direction) {
        throw new BadRequestException({
          error: 'INVALID_PRICE_ALERT_RULE',
          message: 'Percentage rules require thresholdPercent and direction',
        });
      }
      return {
        kind: input.kind,
        unit: null,
        targetUnitPrice: null,
        thresholdPercent: input.thresholdPercent,
        direction: input.direction,
      };
    }

    // MUTE
    return {
      kind: 'MUTE' as const,
      unit: null,
      targetUnitPrice: null,
      thresholdPercent: null,
      direction: null,
    };
  }

  async listRules(query: PriceAlertRulesQueryDto) {
    const rows = await this.prisma.priceAlertRule.findMany({
      where: {
        deletedAt: null,
        ...(query.productId ? { productId: query.productId } : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      },
      include: ruleInclude,
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map((row) => this.view(row));
  }

  async createRule(dto: CreatePriceAlertRuleDto, actorId: string) {
    const hasProduct = Boolean(dto.productId);
    const hasCategory = Boolean(dto.categoryId);
    if (hasProduct === hasCategory) {
      throw new BadRequestException({
        error: 'INVALID_PRICE_ALERT_RULE',
        message: 'Specify exactly one of productId or categoryId',
      });
    }

    const fields = this.normalizeFields(dto);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.productId) {
          const exists = await tx.product.findUnique({ where: { id: dto.productId }, select: { id: true } });
          if (!exists) throw new NotFoundException({ error: 'PRODUCT_NOT_FOUND', message: 'Product not found' });
        }
        if (dto.categoryId) {
          const exists = await tx.category.findFirst({
            where: { id: dto.categoryId, deletedAt: null },
            select: { id: true },
          });
          if (!exists) throw new NotFoundException({ error: 'NOT_FOUND', message: 'Category not found' });
        }

        const created = await tx.priceAlertRule.create({
          data: {
            ...fields,
            productId: dto.productId ?? null,
            categoryId: dto.categoryId ?? null,
            isActive: dto.isActive ?? true,
            createdBy: actorId,
          },
          include: ruleInclude,
        });

        await this.audit.record(
          {
            actorId,
            entityType: 'price_alert_rule',
            entityId: created.id,
            action: 'price_alert_rule.create',
            after: this.view(created),
          },
          tx,
        );

        return this.view(created);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          error: 'PRICE_ALERT_RULE_EXISTS',
          message: 'An active price alert rule already exists for this scope and type',
        });
      }
      throw err;
    }
  }

  async updateRule(id: string, dto: UpdatePriceAlertRuleDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await tx.priceAlertRule.findFirst({
          where: { id, deletedAt: null },
          include: ruleInclude,
        });
        if (!before) throw new NotFoundException({ error: 'NOT_FOUND', message: 'Price alert rule not found' });
        if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) {
          throw new ConflictException({ error: 'CONFLICT', message: 'Price alert rule changed' });
        }

        const nextKind = dto.kind ?? before.kind;
        const fields = this.normalizeFields({
          kind: nextKind,
          unit: dto.unit !== undefined ? dto.unit : before.unit,
          targetUnitPrice:
            dto.targetUnitPrice !== undefined
              ? dto.targetUnitPrice
              : before.targetUnitPrice?.toFixed(4) ?? null,
          thresholdPercent: dto.thresholdPercent !== undefined ? dto.thresholdPercent : before.thresholdPercent,
          direction: dto.direction !== undefined ? dto.direction : before.direction,
        });

        const after = await tx.priceAlertRule.update({
          where: { id },
          data: {
            ...fields,
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          },
          include: ruleInclude,
        });

        await this.audit.record(
          {
            actorId,
            entityType: 'price_alert_rule',
            entityId: after.id,
            action: 'price_alert_rule.update',
            before: this.view(before),
            after: this.view(after),
          },
          tx,
        );

        return this.view(after);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          error: 'PRICE_ALERT_RULE_EXISTS',
          message: 'An active price alert rule already exists for this scope and type',
        });
      }
      throw err;
    }
  }

  async deleteRule(id: string, updatedAt: string, actorId: string) {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.priceAlertRule.findFirst({
        where: { id, deletedAt: null },
        include: ruleInclude,
      });
      if (!before) throw new NotFoundException({ error: 'NOT_FOUND', message: 'Price alert rule not found' });
      if (before.updatedAt.getTime() !== Date.parse(updatedAt)) {
        throw new ConflictException({ error: 'CONFLICT', message: 'Price alert rule changed' });
      }

      await tx.priceAlertRule.update({
        where: { id },
        data: { deletedAt: new Date(), isActive: false },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'price_alert_rule',
          entityId: id,
          action: 'price_alert_rule.delete',
          before: this.view(before),
        },
        tx,
      );
    });
  }

  async listTriggers(query: PriceAlertTriggersQueryDto, actorId: string) {
    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const where: Prisma.InboxItemWhereInput = {
          type: 'PRICE_WARNING',
          ...(query.status && query.status !== 'ALL' ? { status: query.status } : {}),
          ...(await this.access.inboxWhere(read, db)),
        };

        const [total, rawItems] = await Promise.all([
          db.inboxItem.count({ where }),
          db.inboxItem.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
          }),
        ]);

        const receiptItemIds = rawItems.map((item) => item.entityId);
        const receiptItems = receiptItemIds.length
          ? await db.receiptItem.findMany({
              where: { id: { in: receiptItemIds }, receipt: readableReceipts(read) },
              select: {
                id: true,
                rawName: true,
                receiptId: true,
                product: { select: { id: true, name: true, brand: { select: { name: true } } } },
                receipt: { select: { id: true, occurredOn: true, merchant: { select: { id: true, name: true } } } },
              },
            })
          : [];
        const byItemId = new Map(receiptItems.map((ri) => [ri.id, ri]));

        // Respect historyReceiptIds privacy just like InboxService.priceWarningsForViewer
        const historyIds = new Set<string>();
        for (const item of rawItems) {
          const payload = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload) ? item.payload : null;
          if (payload && Array.isArray(payload.historyReceiptIds)) {
            for (const id of payload.historyReceiptIds) {
              if (typeof id === 'string') historyIds.add(id);
            }
          }
        }
        const visibleHistory = historyIds.size
          ? new Set(
              (
                await db.receipt.findMany({
                  where: { id: { in: [...historyIds] }, ...readableReceipts(read) },
                  select: { id: true },
                })
              ).map(({ id }) => id),
            )
          : new Set<string>();

        const items = rawItems.map((item) => {
          const line = byItemId.get(item.entityId);
          const payload =
            item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload) ? item.payload : null;
          const hist = payload && Array.isArray(payload.historyReceiptIds)
            ? payload.historyReceiptIds.filter((v): v is string => typeof v === 'string')
            : null;
          const redacted = hist !== null && hist.some((id) => !visibleHistory.has(id));

          return {
            id: item.id,
            status: item.status,
            createdAt: item.createdAt.toISOString(),
            resolvedAt: item.resolvedAt?.toISOString() ?? null,
            receiptItemId: item.entityId,
            receiptId: line?.receiptId ?? null,
            occurredOn: line?.receipt.occurredOn?.toISOString().slice(0, 10) ?? null,
            merchantName: line?.receipt.merchant?.name ?? null,
            productId: line?.product?.id ?? (typeof payload?.productId === 'string' ? payload.productId : null),
            productName: line?.product?.name ?? line?.rawName ?? null,
            brandName: line?.product?.brand?.name ?? null,
            unit: !redacted && typeof payload?.unit === 'string' ? payload.unit : null,
            unitPrice: !redacted && typeof payload?.unitPrice === 'string' ? payload.unitPrice : null,
            medianUnitPrice: !redacted && typeof payload?.medianUnitPrice === 'string' ? payload.medianUnitPrice : null,
            targetUnitPrice: !redacted && typeof payload?.targetUnitPrice === 'string' ? payload.targetUnitPrice : null,
            ruleId: !redacted && typeof payload?.ruleId === 'string' ? payload.ruleId : null,
            ruleKind: !redacted && typeof payload?.ruleKind === 'string' ? payload.ruleKind : null,
            direction: !redacted && typeof payload?.direction === 'string' ? payload.direction : null,
            thresholdPercent: !redacted && typeof payload?.thresholdPercent === 'number' ? payload.thresholdPercent : null,
          };
        });

        return {
          items,
          total,
          page: query.page,
          pageSize: query.pageSize,
          totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
