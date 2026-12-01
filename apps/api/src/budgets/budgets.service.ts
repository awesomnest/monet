import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { type CategoryBudget, Prisma } from '../generated/prisma/client.js';
import type { BudgetCadence } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { reportRows } from '../reporting/report-query.js';
import { bratislavaToday, monthPeriod, shiftMonth } from '../reporting/reporting.dto.js';
import {
  MoneyError,
  parseMoney,
  round2,
  toMoneyString,
} from '../transactions/money.js';
import {
  BUDGET_CADENCES,
  type BudgetPace,
  computeBudgetPace,
  currentPeriodFor,
  parseBudgetPeriod,
  periodFromStartDate,
  type ResolvedBudgetPeriod,
  shiftBudgetPeriod,
} from './budget-periods.js';
import type {
  BudgetQueryDto,
  CreateBudgetDto,
  DeleteBudgetQueryDto,
  UpdateBudgetDto,
} from './budgets.dto.js';

export type BudgetStatus = 'ON_TRACK' | 'NEAR_LIMIT' | 'OVER_BUDGET';

export interface BudgetCategoryInfo {
  nameEn: string;
  nameSk: string;
  parentId: string | null;
  deletedAt: string | null;
}

export interface BudgetItemView {
  id: string;
  cadence: BudgetCadence;
  period: string;
  month: string | null;
  startsOn: string;
  endsOn: string | null;
  isRecurring: boolean;
  isOverride: boolean;
  recurringLimitEur: string | null;
  categoryId: string | null;
  category: BudgetCategoryInfo | null;
  includesChildren: boolean;
  coveredByParentBudget: boolean;
  parentBudgetCategoryName: { nameEn: string; nameSk: string } | null;
  limitEur: string;
  spentEur: string;
  remainingEur: string;
  utilizationPct: string;
  status: BudgetStatus;
  updatedAt: string;
}

export interface UnbudgetedCategoryView {
  categoryId: string;
  category: {
    nameEn: string;
    nameSk: string;
    parentId: string | null;
  };
  spentEur: string;
}

export interface BudgetPeriodSummary {
  budgetedEur: string;
  spentEur: string;
  remainingEur: string;
  onTrackCount: number;
  nearLimitCount: number;
  overBudgetCount: number;
  totalCount: number;
}

export interface BudgetPeriodResponse {
  cadence: BudgetCadence;
  period: string;
  month: string | null;
  from: string;
  to: string;
  pace: BudgetPace;
  overall: BudgetItemView | null;
  householdSpentEur: string;
  summary: BudgetPeriodSummary;
  items: BudgetItemView[];
  unbudgeted: UnbudgetedCategoryView[];
}

export interface BudgetsOverviewResponse {
  asOf: string;
  cadences: Record<BudgetCadence, BudgetPeriodResponse>;
}

export interface BudgetAveragesResponse {
  monthsUsed: number;
  from: string;
  to: string;
  overallMonthlyAvgEur: string;
  byCategoryMonthlyAvgEur: Record<string, string>;
}

interface CategoryNode {
  id: string;
  parentId: string | null;
  nameEn: string;
  nameSk: string;
  sortOrder: number;
  deletedAt: Date | null;
}

interface CategoryTree {
  byId: Map<string, CategoryNode>;
  childrenByParent: Map<string, CategoryNode[]>;
}

interface EffectiveRow {
  row: CategoryBudget;
  isOverride: boolean;
  recurringLimitEur: string | null;
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function budgetView(row: CategoryBudget) {
  const startsOn = isoDate(row.startsOn);
  const period = periodFromStartDate(row.cadence, row.startsOn);
  return {
    id: row.id,
    cadence: row.cadence,
    period,
    month: row.cadence === 'MONTHLY' ? startsOn.slice(0, 7) : null,
    startsOn,
    endsOn: row.endsOn ? isoDate(row.endsOn) : null,
    isRecurring: row.isRecurring,
    categoryId: row.categoryId,
    limitEur: toMoneyString(row.limitEur),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function parseLimit(value: string): string {
  try {
    return toMoneyString(parseMoney(value));
  } catch (error) {
    if (error instanceof MoneyError) throw new BadRequestException();
    throw error;
  }
}

function buildCategoryTree(rows: CategoryNode[]): CategoryTree {
  const byId = new Map<string, CategoryNode>();
  const childrenByParent = new Map<string, CategoryNode[]>();
  for (const row of rows) {
    byId.set(row.id, row);
    if (row.parentId) {
      const siblings = childrenByParent.get(row.parentId) ?? [];
      siblings.push(row);
      childrenByParent.set(row.parentId, siblings);
    }
  }
  return { byId, childrenByParent };
}

export function computeSubtreeSpending(
  tree: CategoryTree,
  directByCategory: Map<string, Decimal>,
): Map<string, Decimal> {
  const memo = new Map<string, Decimal>();
  const visit = (id: string, stack: Set<string>): Decimal => {
    const cached = memo.get(id);
    if (cached) return cached;
    if (stack.has(id)) return new Decimal(0);
    stack.add(id);
    let total = directByCategory.get(id) ?? new Decimal(0);
    for (const child of tree.childrenByParent.get(id) ?? []) {
      total = total.plus(visit(child.id, stack));
    }
    stack.delete(id);
    memo.set(id, total);
    return total;
  };
  for (const id of tree.byId.keys()) {
    visit(id, new Set());
  }
  return memo;
}

function computeStatus(
  spent: Decimal,
  limit: Decimal,
  elapsedPct: Decimal,
): { utilizationPct: string; status: BudgetStatus } {
  const util = limit.gt(0) ? spent.div(limit).times(100) : new Decimal(0);
  let status: BudgetStatus = 'ON_TRACK';
  if (spent.gt(limit)) {
    status = 'OVER_BUDGET';
  } else if (
    util.gte(80) ||
    (elapsedPct.gte(15) && elapsedPct.lt(100) && util.gt(elapsedPct.plus(12)))
  ) {
    status = 'NEAR_LIMIT';
  }
  return { utilizationPct: util.toFixed(1), status };
}

function resolveEffectiveBudgets(rows: CategoryBudget[]): Map<string, EffectiveRow> {
  const recurringByScope = new Map<string, CategoryBudget>();
  const oneTimeByScope = new Map<string, CategoryBudget>();
  for (const row of rows) {
    const key = row.categoryId ?? 'OVERALL';
    if (row.isRecurring) recurringByScope.set(key, row);
    else oneTimeByScope.set(key, row);
  }
  const result = new Map<string, EffectiveRow>();
  const keys = new Set([...recurringByScope.keys(), ...oneTimeByScope.keys()]);
  for (const key of keys) {
    const oneTime = oneTimeByScope.get(key);
    const recurring = recurringByScope.get(key);
    if (oneTime) {
      result.set(key, {
        row: oneTime,
        isOverride: Boolean(recurring),
        recurringLimitEur: recurring ? toMoneyString(recurring.limitEur) : null,
      });
    } else if (recurring) {
      result.set(key, {
        row: recurring,
        isOverride: false,
        recurringLimitEur: null,
      });
    }
  }
  return result;
}

function findBudgetedAncestor(
  categoryId: string,
  budgetedIds: Set<string>,
  tree: CategoryTree,
): CategoryNode | null {
  let cursor = tree.byId.get(categoryId)?.parentId ?? null;
  const seen = new Set<string>([categoryId]);
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (budgetedIds.has(cursor)) {
      return tree.byId.get(cursor) ?? null;
    }
    cursor = tree.byId.get(cursor)?.parentId ?? null;
  }
  return null;
}

@Injectable()
export class BudgetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly categories: CategoriesService,
    private readonly audit: AuditService,
  ) {}

  list(actorId: string, query: BudgetQueryDto = {}): Promise<BudgetPeriodResponse> {
    const cadence: BudgetCadence = query.cadence ?? 'MONTHLY';
    if (query.month && query.cadence && query.cadence !== 'MONTHLY') {
      throw new BadRequestException({
        error: 'INVALID_BUDGET_PERIOD',
        message: 'Month parameter is only valid for monthly budgets',
      });
    }
    const today = bratislavaToday();
    const resolved = parseBudgetPeriod(cadence, query.period ?? query.month, today);

    return this.prisma.$transaction(
      async (tx) => {
        const [{ read }, categoryRows] = await Promise.all([
          this.access.scope(actorId, tx),
          this.loadCategories(tx),
        ]);
        const tree = buildCategoryTree(categoryRows);
        return this.buildPeriodResponse(tx, resolved, today, read, tree);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  overview(actorId: string): Promise<BudgetsOverviewResponse> {
    const today = bratislavaToday();
    return this.prisma.$transaction(
      async (tx) => {
        const [{ read }, categoryRows] = await Promise.all([
          this.access.scope(actorId, tx),
          this.loadCategories(tx),
        ]);
        const tree = buildCategoryTree(categoryRows);
        const entries = await Promise.all(
          BUDGET_CADENCES.map(async (cadence) => {
            const resolved = parseBudgetPeriod(
              cadence,
              currentPeriodFor(cadence, today),
              today,
            );
            const data = await this.buildPeriodResponse(tx, resolved, today, read, tree);
            return [cadence, data] as const;
          }),
        );
        return {
          asOf: today,
          cadences: Object.fromEntries(entries) as Record<BudgetCadence, BudgetPeriodResponse>,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  averages(actorId: string): Promise<BudgetAveragesResponse> {
    const today = bratislavaToday();
    const currentMonth = today.slice(0, 7);
    const months = [
      shiftMonth(currentMonth, -3),
      shiftMonth(currentMonth, -2),
      shiftMonth(currentMonth, -1),
    ];
    const from = monthPeriod(months[0]!).from;
    const to = monthPeriod(months[2]!).to;

    return this.prisma.$transaction(
      async (tx) => {
        const [{ read }, categoryRows] = await Promise.all([
          this.access.scope(actorId, tx),
          this.loadCategories(tx),
        ]);
        const tree = buildCategoryTree(categoryRows);
        const { householdSpent, directByCategory } = await this.periodSpending(
          tx,
          { from, to },
          read,
        );
        const subtree = computeSubtreeSpending(tree, directByCategory);
        const divisor = new Decimal(months.length);
        const byCategoryMonthlyAvgEur: Record<string, string> = {};
        for (const [id, total] of subtree.entries()) {
          if (total.gt(0)) {
            byCategoryMonthlyAvgEur[id] = toMoneyString(round2(total.div(divisor)));
          }
        }
        return {
          monthsUsed: months.length,
          from,
          to,
          overallMonthlyAvgEur: toMoneyString(round2(householdSpent.div(divisor))),
          byCategoryMonthlyAvgEur,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * Resolves active monthly category budgets (with one-time override precedence and
   * parent-category rollup) for Predictions budgetWatch.
   */
  async resolveMonthlyBudgetsForPredictions(
    tx: Prisma.TransactionClient,
    month: string,
    directMtdByCategory: Map<string, Decimal>,
  ): Promise<
    {
      categoryId: string;
      nameEn: string;
      nameSk: string;
      limitEur: Decimal;
      actualMtdEur: Decimal;
    }[]
  > {
    const resolved = parseBudgetPeriod('MONTHLY', month);
    const [rawBudgets, categoryRows] = await Promise.all([
      this.findRowsCoveringStart(tx, 'MONTHLY', resolved.startsOnDate),
      this.loadCategories(tx),
    ]);
    const tree = buildCategoryTree(categoryRows);
    const subtreeMtd = computeSubtreeSpending(tree, directMtdByCategory);
    const effective = resolveEffectiveBudgets(rawBudgets);

    const results: {
      categoryId: string;
      nameEn: string;
      nameSk: string;
      limitEur: Decimal;
      actualMtdEur: Decimal;
    }[] = [];

    for (const { row } of effective.values()) {
      if (!row.categoryId) continue;
      const cat = tree.byId.get(row.categoryId);
      if (!cat) continue;
      results.push({
        categoryId: row.categoryId,
        nameEn: cat.nameEn,
        nameSk: cat.nameSk,
        limitEur: new Decimal(row.limitEur.toString()),
        actualMtdEur: subtreeMtd.get(row.categoryId) ?? new Decimal(0),
      });
    }
    return results;
  }

  async create(dto: CreateBudgetDto, actorId: string) {
    const cadence: BudgetCadence = dto.cadence ?? 'MONTHLY';
    if (dto.month && dto.cadence && dto.cadence !== 'MONTHLY') {
      throw new BadRequestException({
        error: 'INVALID_BUDGET_PERIOD',
        message: 'Month parameter is only valid for monthly budgets',
      });
    }
    const rawPeriod = dto.period ?? dto.month;
    if (!rawPeriod) {
      throw new BadRequestException({
        error: 'INVALID_BUDGET_PERIOD',
        message: 'Budget period is required',
      });
    }
    const resolved = parseBudgetPeriod(cadence, rawPeriod);
    const isRecurring = dto.isRecurring ?? false;
    const limitEur = parseLimit(dto.limitEur);
    const categoryId = dto.categoryId?.toLowerCase() ?? null;

    let endsOnDate: Date | null = null;
    if (!isRecurring) {
      if (dto.endsPeriod) {
        throw new BadRequestException({
          error: 'INVALID_BUDGET_PERIOD',
          message: 'One-time budgets cannot specify an end period',
        });
      }
      endsOnDate = resolved.startsOnDate;
    } else if (dto.endsPeriod) {
      const resolvedEnd = parseBudgetPeriod(cadence, dto.endsPeriod);
      if (resolvedEnd.startsOn < resolved.startsOn) {
        throw new BadRequestException({
          error: 'INVALID_BUDGET_PERIOD',
          message: 'End period must be on or after start period',
        });
      }
      endsOnDate = resolvedEnd.startsOnDate;
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (categoryId) await this.categories.requireActive(tx, categoryId);
        await this.lockScope(tx, cadence, categoryId);

        if (isRecurring) {
          await this.ensureNoRecurringOverlap(
            tx,
            cadence,
            categoryId,
            resolved.startsOnDate,
            endsOnDate,
          );
        }

        const budget = await tx.categoryBudget.create({
          data: {
            cadence,
            startsOn: resolved.startsOnDate,
            endsOn: endsOnDate,
            isRecurring,
            categoryId,
            limitEur,
          },
        });
        const after = budgetView(budget);
        await this.audit.record(
          {
            actorId,
            entityType: 'category_budget',
            entityId: budget.id,
            action: 'category_budget.create',
            after,
          },
          tx,
        );
        return after;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          error: 'CATEGORY_BUDGET_EXISTS',
          message: 'This scope already has a budget for the selected period and cadence',
        });
      }
      throw error;
    }
  }

  async update(id: string, dto: UpdateBudgetDto, actorId: string) {
    const limitEur = parseLimit(dto.limitEur);
    const scope = dto.scope ?? 'IN_PLACE';

    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await tx.categoryBudget.findUnique({
          where: { id, deletedAt: null },
        });
        if (!before) throw new NotFoundException();
        if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) {
          throw new ConflictException();
        }

        await this.lockScope(tx, before.cadence, before.categoryId);

        // Re-check row version under lock
        const locked = await tx.categoryBudget.findUnique({
          where: { id, deletedAt: null },
        });
        if (!locked) throw new NotFoundException();
        if (locked.updatedAt.getTime() !== Date.parse(dto.updatedAt)) {
          throw new ConflictException();
        }

        if (scope === 'THIS_PERIOD') {
          if (!dto.period) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'Period is required for single-period override',
            });
          }
          const target = parseBudgetPeriod(locked.cadence, dto.period);
          if (!locked.isRecurring) {
            if (isoDate(locked.startsOn) !== target.startsOn) {
              throw new BadRequestException({
                error: 'INVALID_BUDGET_PERIOD',
                message: 'Period does not match this one-time budget',
              });
            }
            return this.updateRowInPlace(tx, locked, { limitEur }, actorId);
          }
          this.ensureCoversDate(locked, target.startsOn);

          const existingOverride = await tx.categoryBudget.findFirst({
            where: {
              deletedAt: null,
              cadence: locked.cadence,
              categoryId: locked.categoryId,
              isRecurring: false,
              startsOn: target.startsOnDate,
            },
          });
          if (existingOverride) {
            return this.updateRowInPlace(tx, existingOverride, { limitEur }, actorId);
          }

          const created = await tx.categoryBudget.create({
            data: {
              cadence: locked.cadence,
              startsOn: target.startsOnDate,
              endsOn: target.startsOnDate,
              isRecurring: false,
              categoryId: locked.categoryId,
              limitEur,
            },
          });
          const after = budgetView(created);
          await this.audit.record(
            {
              actorId,
              entityType: 'category_budget',
              entityId: created.id,
              action: 'category_budget.create',
              after,
            },
            tx,
          );
          return after;
        }

        if (scope === 'FORWARD') {
          if (!locked.isRecurring) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'Forward scope only applies to recurring budgets',
            });
          }
          if (!dto.period) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'Period is required for forward edits',
            });
          }
          const target = parseBudgetPeriod(locked.cadence, dto.period);
          this.ensureCoversDate(locked, target.startsOn);

          const nextEndsOn =
            dto.endsPeriod === undefined
              ? locked.endsOn
              : dto.endsPeriod === null
                ? null
                : parseBudgetPeriod(locked.cadence, dto.endsPeriod).startsOnDate;
          if (nextEndsOn && isoDate(nextEndsOn) < target.startsOn) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'End period must be on or after start period',
            });
          }

          if (target.startsOn === isoDate(locked.startsOn)) {
            await this.ensureNoRecurringOverlap(
              tx,
              locked.cadence,
              locked.categoryId,
              locked.startsOn,
              nextEndsOn,
              locked.id,
            );
            return this.updateRowInPlace(
              tx,
              locked,
              { limitEur, endsOn: nextEndsOn },
              actorId,
            );
          }

          const prevPeriod = shiftBudgetPeriod(locked.cadence, target.period, -1);
          const prevEndsOn = parseBudgetPeriod(locked.cadence, prevPeriod).startsOnDate;
          await this.ensureNoRecurringOverlap(
            tx,
            locked.cadence,
            locked.categoryId,
            target.startsOnDate,
            nextEndsOn,
            locked.id,
          );

          await this.updateRowInPlace(tx, locked, { endsOn: prevEndsOn }, actorId);

          const split = await tx.categoryBudget.create({
            data: {
              cadence: locked.cadence,
              startsOn: target.startsOnDate,
              endsOn: nextEndsOn,
              isRecurring: true,
              categoryId: locked.categoryId,
              limitEur,
            },
          });
          const after = budgetView(split);
          await this.audit.record(
            {
              actorId,
              entityType: 'category_budget',
              entityId: split.id,
              action: 'category_budget.create',
              after,
            },
            tx,
          );
          return after;
        }

        // IN_PLACE
        let nextEndsOn: Date | null | undefined = undefined;
        if (dto.endsPeriod !== undefined) {
          if (!locked.isRecurring) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'One-time budgets cannot change end period',
            });
          }
          nextEndsOn =
            dto.endsPeriod === null
              ? null
              : parseBudgetPeriod(locked.cadence, dto.endsPeriod).startsOnDate;
          if (nextEndsOn && isoDate(nextEndsOn) < isoDate(locked.startsOn)) {
            throw new BadRequestException({
              error: 'INVALID_BUDGET_PERIOD',
              message: 'End period must be on or after start period',
            });
          }
          await this.ensureNoRecurringOverlap(
            tx,
            locked.cadence,
            locked.categoryId,
            locked.startsOn,
            nextEndsOn,
            locked.id,
          );
        }

        return this.updateRowInPlace(
          tx,
          locked,
          nextEndsOn !== undefined ? { limitEur, endsOn: nextEndsOn } : { limitEur },
          actorId,
        );
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          error: 'CATEGORY_BUDGET_EXISTS',
          message: 'This scope already has a budget for the selected period and cadence',
        });
      }
      throw error;
    }
  }

  async remove(
    id: string,
    query: DeleteBudgetQueryDto,
    actorId: string,
  ): Promise<void> {
    const scope = query.scope ?? 'ALL';
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.categoryBudget.findUnique({
        where: { id, deletedAt: null },
      });
      if (!before) throw new NotFoundException();
      if (before.updatedAt.getTime() !== Date.parse(query.updatedAt)) {
        throw new ConflictException();
      }

      await this.lockScope(tx, before.cadence, before.categoryId);

      const locked = await tx.categoryBudget.findUnique({
        where: { id, deletedAt: null },
      });
      if (!locked) throw new NotFoundException();
      if (locked.updatedAt.getTime() !== Date.parse(query.updatedAt)) {
        throw new ConflictException();
      }

      if (scope === 'FORWARD' && locked.isRecurring) {
        if (!query.period) {
          throw new BadRequestException({
            error: 'INVALID_BUDGET_PERIOD',
            message: 'Period is required to stop a recurring budget forward',
          });
        }
        const target = parseBudgetPeriod(locked.cadence, query.period);
        this.ensureCoversDate(locked, target.startsOn);

        if (target.startsOn > isoDate(locked.startsOn)) {
          const prevPeriod = shiftBudgetPeriod(locked.cadence, target.period, -1);
          const prevEndsOn = parseBudgetPeriod(locked.cadence, prevPeriod).startsOnDate;
          await this.updateRowInPlace(tx, locked, { endsOn: prevEndsOn }, actorId);
          return;
        }
      }

      await this.updateRowInPlace(tx, locked, { deletedAt: new Date() }, actorId);
    });
  }

  private async buildPeriodResponse(
    tx: Prisma.TransactionClient,
    resolved: ResolvedBudgetPeriod,
    today: string,
    readableAccountIds: string[],
    tree: CategoryTree,
  ): Promise<BudgetPeriodResponse> {
    const pace = computeBudgetPace(resolved, today);
    const elapsedPct = new Decimal(pace.elapsedPct);

    const [rawBudgets, spending] = await Promise.all([
      this.findRowsCoveringStart(tx, resolved.cadence, resolved.startsOnDate),
      this.periodSpending(tx, { from: resolved.from, to: resolved.to }, readableAccountIds),
    ]);

    const effective = resolveEffectiveBudgets(rawBudgets);
    const subtreeSpend = computeSubtreeSpending(tree, spending.directByCategory);

    const budgetedCategoryIds = new Set<string>();
    for (const { row } of effective.values()) {
      if (row.categoryId) budgetedCategoryIds.add(row.categoryId);
    }

    let overall: BudgetItemView | null = null;
    const categoryEntries: { sortOrder: number; categoryId: string; item: BudgetItemView }[] = [];

    for (const entry of effective.values()) {
      const { row, isOverride, recurringLimitEur } = entry;
      const limit = new Decimal(row.limitEur.toString());

      if (row.categoryId === null) {
        const spent = spending.householdSpent;
        const remaining = limit.minus(spent);
        const { utilizationPct, status } = computeStatus(spent, limit, elapsedPct);
        overall = {
          ...budgetView(row),
          period: resolved.period,
          month: resolved.cadence === 'MONTHLY' ? resolved.period : null,
          isOverride,
          recurringLimitEur,
          categoryId: null,
          category: null,
          includesChildren: false,
          coveredByParentBudget: false,
          parentBudgetCategoryName: null,
          spentEur: toMoneyString(spent),
          remainingEur: toMoneyString(remaining),
          utilizationPct,
          status,
        };
        continue;
      }

      const cat = tree.byId.get(row.categoryId);
      const spent = subtreeSpend.get(row.categoryId) ?? new Decimal(0);
      const remaining = limit.minus(spent);
      const { utilizationPct, status } = computeStatus(spent, limit, elapsedPct);
      const hasChildren = (tree.childrenByParent.get(row.categoryId)?.length ?? 0) > 0;
      const ancestor = findBudgetedAncestor(row.categoryId, budgetedCategoryIds, tree);

      categoryEntries.push({
        sortOrder: cat?.sortOrder ?? Number.MAX_SAFE_INTEGER,
        categoryId: row.categoryId,
        item: {
          ...budgetView(row),
          period: resolved.period,
          month: resolved.cadence === 'MONTHLY' ? resolved.period : null,
          isOverride,
          recurringLimitEur,
          categoryId: row.categoryId,
          category: cat
            ? {
                nameEn: cat.nameEn,
                nameSk: cat.nameSk,
                parentId: cat.parentId,
                deletedAt: cat.deletedAt ? cat.deletedAt.toISOString() : null,
              }
            : null,
          includesChildren: hasChildren,
          coveredByParentBudget: ancestor !== null,
          parentBudgetCategoryName: ancestor
            ? { nameEn: ancestor.nameEn, nameSk: ancestor.nameSk }
            : null,
          spentEur: toMoneyString(spent),
          remainingEur: toMoneyString(remaining),
          utilizationPct,
          status,
        },
      });
    }

    categoryEntries.sort(
      (a, b) => a.sortOrder - b.sortOrder || a.categoryId.localeCompare(b.categoryId),
    );
    const items = categoryEntries.map((e) => e.item);

    // Deduplicated summary across top-level budgeted categories (preventing parent+child double count)
    let budgetedTotal = new Decimal(0);
    let spentTotal = new Decimal(0);
    let onTrackCount = 0;
    let nearLimitCount = 0;
    let overBudgetCount = 0;
    for (const item of items) {
      if (item.status === 'OVER_BUDGET') overBudgetCount += 1;
      else if (item.status === 'NEAR_LIMIT') nearLimitCount += 1;
      else onTrackCount += 1;

      if (!item.coveredByParentBudget) {
        budgetedTotal = budgetedTotal.plus(item.limitEur);
        spentTotal = spentTotal.plus(item.spentEur);
      }
    }

    // Unbudgeted categories: direct spend > 0 and not covered by self or an active ancestor budget
    const unbudgeted: UnbudgetedCategoryView[] = [];
    for (const [catId, directAmount] of spending.directByCategory.entries()) {
      if (!directAmount.gt(0)) continue;
      if (budgetedCategoryIds.has(catId)) continue;
      if (findBudgetedAncestor(catId, budgetedCategoryIds, tree)) continue;
      const cat = tree.byId.get(catId);
      if (!cat || cat.deletedAt) continue;
      unbudgeted.push({
        categoryId: catId,
        category: {
          nameEn: cat.nameEn,
          nameSk: cat.nameSk,
          parentId: cat.parentId,
        },
        spentEur: toMoneyString(directAmount),
      });
    }
    unbudgeted.sort((a, b) => new Decimal(b.spentEur).comparedTo(a.spentEur));

    return {
      cadence: resolved.cadence,
      period: resolved.period,
      month: resolved.cadence === 'MONTHLY' ? resolved.period : null,
      from: resolved.from,
      to: resolved.to,
      pace,
      overall,
      householdSpentEur: toMoneyString(spending.householdSpent),
      summary: {
        budgetedEur: toMoneyString(budgetedTotal),
        spentEur: toMoneyString(spentTotal),
        remainingEur: toMoneyString(budgetedTotal.minus(spentTotal)),
        onTrackCount,
        nearLimitCount,
        overBudgetCount,
        totalCount: items.length,
      },
      items,
      unbudgeted,
    };
  }

  private loadCategories(tx: Prisma.TransactionClient): Promise<CategoryNode[]> {
    return tx.category.findMany({
      select: {
        id: true,
        parentId: true,
        nameEn: true,
        nameSk: true,
        sortOrder: true,
        deletedAt: true,
      },
    });
  }

  private findRowsCoveringStart(
    tx: Prisma.TransactionClient,
    cadence: BudgetCadence,
    startsOnDate: Date,
  ): Promise<CategoryBudget[]> {
    return tx.categoryBudget.findMany({
      where: {
        cadence,
        deletedAt: null,
        startsOn: { lte: startsOnDate },
        OR: [{ endsOn: null }, { endsOn: { gte: startsOnDate } }],
      },
    });
  }

  private async periodSpending(
    tx: Prisma.TransactionClient,
    period: { from: string; to: string },
    readableAccountIds: string[],
  ): Promise<{ householdSpent: Decimal; directByCategory: Map<string, Decimal> }> {
    const directByCategory = new Map<string, Decimal>();
    let householdSpent = new Decimal(0);
    if (!readableAccountIds.length) {
      return { householdSpent, directByCategory };
    }
    for (const row of await reportRows(tx, period, readableAccountIds)) {
      if (row.dimension === 'total' && row.expenseEur !== null) {
        householdSpent = new Decimal(row.expenseEur);
      } else if (
        row.dimension === 'category' &&
        row.id &&
        row.expenseEur !== null
      ) {
        directByCategory.set(row.id, new Decimal(row.expenseEur));
      }
    }
    return { householdSpent, directByCategory };
  }

  private async lockScope(
    tx: Prisma.TransactionClient,
    cadence: BudgetCadence,
    categoryId: string | null,
  ): Promise<void> {
    const key = `category_budget:${cadence}:${categoryId ?? 'overall'}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  private async ensureNoRecurringOverlap(
    tx: Prisma.TransactionClient,
    cadence: BudgetCadence,
    categoryId: string | null,
    startsOn: Date,
    endsOn: Date | null,
    excludeId?: string,
  ): Promise<void> {
    const overlap = await tx.categoryBudget.findFirst({
      where: {
        deletedAt: null,
        cadence,
        categoryId,
        isRecurring: true,
        ...(excludeId ? { id: { not: excludeId } } : {}),
        ...(endsOn ? { startsOn: { lte: endsOn } } : {}),
        OR: [{ endsOn: null }, { endsOn: { gte: startsOn } }],
      },
      select: { id: true },
    });
    if (overlap) {
      throw new ConflictException({
        error: 'CATEGORY_BUDGET_EXISTS',
        message: 'An overlapping recurring budget already exists for this scope and cadence',
      });
    }
  }

  private ensureCoversDate(row: CategoryBudget, targetStartsOn: string): void {
    const rowStart = isoDate(row.startsOn);
    const rowEnd = row.endsOn ? isoDate(row.endsOn) : null;
    if (targetStartsOn < rowStart || (rowEnd !== null && targetStartsOn > rowEnd)) {
      throw new BadRequestException({
        error: 'INVALID_BUDGET_PERIOD',
        message: 'Target period is outside this budget schedule range',
      });
    }
  }

  private async updateRowInPlace(
    tx: Prisma.TransactionClient,
    before: CategoryBudget,
    data: { limitEur?: string; endsOn?: Date | null; deletedAt?: Date },
    actorId: string,
  ) {
    const [budget] = await tx.categoryBudget.updateManyAndReturn({
      where: { id: before.id, deletedAt: null, updatedAt: before.updatedAt },
      data: {
        ...data,
        updatedAt: new Date(
          Math.max(Date.now(), before.updatedAt.getTime() + 1),
        ),
      },
    });
    if (!budget) throw new ConflictException();
    const after = budgetView(budget);
    await this.audit.record(
      {
        actorId,
        entityType: 'category_budget',
        entityId: before.id,
        action: budget.deletedAt
          ? 'category_budget.delete'
          : 'category_budget.update',
        before: budgetView(before),
        after: budget.deletedAt
          ? { ...after, deletedAt: budget.deletedAt }
          : after,
      },
      tx,
    );
    return after;
  }
}
