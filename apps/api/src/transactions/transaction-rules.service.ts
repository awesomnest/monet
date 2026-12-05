import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import type { CreateTransactionRuleDto, TestTransactionRulesDto, UpdateTransactionRuleDto } from './transaction-rules.dto.js';
import { findMatchingTransactionRule, normalizeIban, validateRuleRegex } from './transaction-rules.matcher.js';

const RULE_INCLUDE = {
  account: { select: { id: true, name: true, currency: true } },
  category: { select: { id: true, nameSk: true, nameEn: true } },
  incomeSource: { select: { id: true, label: true, accountId: true } },
  beneficiary: { select: { id: true, name: true } },
  event: { select: { id: true, name: true } },
} satisfies Prisma.TransactionRuleInclude;

type RuleRow = Prisma.TransactionRuleGetPayload<{ include: typeof RULE_INCLUDE }>;

function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    isActive: row.isActive,
    accountId: row.accountId,
    account: row.account,
    transactionType: row.transactionType,
    field: row.field,
    matchMode: row.matchMode,
    pattern: row.pattern,
    categoryId: row.categoryId,
    category: row.category,
    incomeSourceId: row.incomeSourceId,
    incomeSource: row.incomeSource,
    beneficiaryId: row.beneficiaryId,
    beneficiary: row.beneficiary,
    eventId: row.eventId,
    event: row.event,
    cleanDescription: row.cleanDescription,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class TransactionRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
  ) {}

  async list(actorId: string) {
    const scope = await this.access.scope(actorId);
    const rows = await this.prisma.transactionRule.findMany({
      where: {
        deletedAt: null,
        OR: [{ accountId: null }, { accountId: { in: scope.read } }],
      },
      include: RULE_INCLUDE,
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return { items: rows.map(serializeRule) };
  }

  async create(dto: CreateTransactionRuleDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.access.scope(actorId, tx);
      const accountId = dto.accountId?.toLowerCase() ?? null;
      if (accountId) this.access.requireWrite(scope, accountId);

      const matchMode = dto.matchMode ?? 'CONTAINS';
      const pattern = this.validatePattern(dto.field, matchMode, dto.pattern);
      const refs = await this.validateReferences(tx, {
        accountId,
        transactionType: dto.transactionType ?? null,
        categoryId: dto.categoryId ?? null,
        incomeSourceId: dto.incomeSourceId ?? null,
        beneficiaryId: dto.beneficiaryId ?? null,
        eventId: dto.eventId ?? null,
        cleanDescription: dto.cleanDescription ?? null,
      });

      const created = await tx.transactionRule.create({
        data: {
          name: dto.name.trim(),
          priority: dto.priority ?? 100,
          isActive: dto.isActive ?? true,
          accountId,
          transactionType: dto.transactionType ?? null,
          field: dto.field,
          matchMode,
          pattern,
          categoryId: refs.categoryId,
          incomeSourceId: refs.incomeSourceId,
          beneficiaryId: refs.beneficiaryId,
          eventId: refs.eventId,
          cleanDescription: refs.cleanDescription,
          createdBy: actorId,
        },
        include: RULE_INCLUDE,
      });
      const view = serializeRule(created);
      await this.audit.record(
        { actorId, entityType: 'transaction_rule', entityId: created.id, action: 'transaction_rule.create', after: view },
        tx,
      );
      return view;
    });
  }

  async update(id: string, dto: UpdateTransactionRuleDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.transactionRule.findFirst({
        where: { id: id.toLowerCase(), deletedAt: null },
        include: RULE_INCLUDE,
      });
      if (!existing) throw new NotFoundException();

      const scope = await this.access.scope(actorId, tx);
      if (existing.accountId) this.access.requireWrite(scope, existing.accountId);
      const nextAccountId = dto.accountId !== undefined ? (dto.accountId?.toLowerCase() ?? null) : existing.accountId;
      if (nextAccountId) this.access.requireWrite(scope, nextAccountId);

      const nextField = dto.field ?? existing.field;
      const nextMatchMode = dto.matchMode ?? existing.matchMode;
      const nextPattern = this.validatePattern(nextField, nextMatchMode, dto.pattern ?? existing.pattern);
      const nextType = dto.transactionType !== undefined ? dto.transactionType : existing.transactionType;

      const refs = await this.validateReferences(tx, {
        accountId: nextAccountId,
        transactionType: nextType,
        categoryId: dto.categoryId !== undefined ? dto.categoryId : existing.categoryId,
        incomeSourceId: dto.incomeSourceId !== undefined ? dto.incomeSourceId : existing.incomeSourceId,
        beneficiaryId: dto.beneficiaryId !== undefined ? dto.beneficiaryId : existing.beneficiaryId,
        eventId: dto.eventId !== undefined ? dto.eventId : existing.eventId,
        cleanDescription: dto.cleanDescription !== undefined ? dto.cleanDescription : existing.cleanDescription,
      });

      const before = serializeRule(existing);
      const updated = await tx.transactionRule.update({
        where: { id: existing.id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : existing.name,
          priority: dto.priority ?? existing.priority,
          isActive: dto.isActive ?? existing.isActive,
          accountId: nextAccountId,
          transactionType: nextType,
          field: nextField,
          matchMode: nextMatchMode,
          pattern: nextPattern,
          categoryId: refs.categoryId,
          incomeSourceId: refs.incomeSourceId,
          beneficiaryId: refs.beneficiaryId,
          eventId: refs.eventId,
          cleanDescription: refs.cleanDescription,
        },
        include: RULE_INCLUDE,
      });
      const after = serializeRule(updated);
      await this.audit.record(
        { actorId, entityType: 'transaction_rule', entityId: updated.id, action: 'transaction_rule.update', before, after },
        tx,
      );
      return after;
    });
  }

  async remove(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.transactionRule.findFirst({
        where: { id: id.toLowerCase(), deletedAt: null },
        include: RULE_INCLUDE,
      });
      if (!existing) throw new NotFoundException();
      const scope = await this.access.scope(actorId, tx);
      if (existing.accountId) this.access.requireWrite(scope, existing.accountId);

      const before = serializeRule(existing);
      await tx.transactionRule.update({
        where: { id: existing.id },
        data: { deletedAt: new Date(), isActive: false },
      });
      await this.audit.record(
        { actorId, entityType: 'transaction_rule', entityId: existing.id, action: 'transaction_rule.delete', before },
        tx,
      );
      return { ok: true };
    });
  }

  async test(dto: TestTransactionRulesDto, actorId: string) {
    const scope = await this.access.scope(actorId);
    const accountId = dto.accountId?.toLowerCase() ?? null;
    if (accountId) this.access.requireRead(scope, accountId);

    const rules = await this.prisma.transactionRule.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        OR: accountId ? [{ accountId: null }, { accountId }] : [{ accountId: null }, { accountId: { in: scope.read } }],
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const match = findMatchingTransactionRule(
      {
        accountId,
        type: dto.type ?? null,
        counterparty: dto.counterparty ?? null,
        description: dto.description ?? null,
        iban: dto.iban ?? null,
      },
      rules,
    );
    return { match };
  }

  async activeRulesForAccount(accountId: string, db: Prisma.TransactionClient = this.prisma) {
    return db.transactionRule.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        OR: [{ accountId: null }, { accountId }],
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  private validatePattern(
    field: 'COUNTERPARTY' | 'DESCRIPTION' | 'IBAN',
    matchMode: 'CONTAINS' | 'EXACT' | 'REGEX',
    raw: string,
  ): string {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new BadRequestException({ error: 'RULE_PATTERN_EMPTY', message: 'Rule pattern cannot be empty' });
    }
    if (matchMode === 'REGEX') {
      const check = validateRuleRegex(trimmed);
      if (!check.ok) {
        throw new BadRequestException({ error: check.reason, message: 'Invalid or unsafe regular expression' });
      }
      return trimmed;
    }
    return field === 'IBAN' ? normalizeIban(trimmed) : trimmed;
  }

  private async validateReferences(
    tx: Prisma.TransactionClient,
    input: {
      accountId: string | null;
      transactionType: 'EXPENSE' | 'INCOME' | 'TRANSFER' | null;
      categoryId: string | null;
      incomeSourceId: string | null;
      beneficiaryId: string | null;
      eventId: string | null;
      cleanDescription: string | null;
    },
  ) {
    const categoryId = input.categoryId?.toLowerCase() ?? null;
    const incomeSourceId = input.incomeSourceId?.toLowerCase() ?? null;
    const beneficiaryId = input.beneficiaryId?.toLowerCase() ?? null;
    const eventId = input.eventId?.toLowerCase() ?? null;
    const cleanDescription = input.cleanDescription?.trim() || null;

    if (!categoryId && !incomeSourceId && !beneficiaryId && !eventId && !cleanDescription) {
      throw new BadRequestException({
        error: 'RULE_ACTION_REQUIRED',
        message: 'Rule must assign at least a category, income source, beneficiary, event, or clean description',
      });
    }

    if (categoryId) await this.categories.requireActive(tx, categoryId);

    if (incomeSourceId) {
      const source = await tx.incomeSource.findFirst({ where: { id: incomeSourceId, archivedAt: null } });
      if (!source) throw new NotFoundException();
      if (input.accountId && source.accountId !== input.accountId) {
        throw new BadRequestException({
          error: 'INCOME_SOURCE_ACCOUNT_MISMATCH',
          message: 'Income source does not belong to the selected account',
        });
      }
      if (input.transactionType && input.transactionType !== 'INCOME') {
        throw new BadRequestException({
          error: 'INCOME_SOURCE_TYPE_MISMATCH',
          message: 'Income source can only be used on INCOME rules',
        });
      }
    }

    if (beneficiaryId) {
      const person = await tx.person.findFirst({ where: { id: beneficiaryId, isActive: true } });
      if (!person) throw new NotFoundException();
    }

    if (eventId) {
      const event = await tx.event.findFirst({ where: { id: eventId, deletedAt: null } });
      if (!event) throw new NotFoundException();
    }

    return { categoryId, incomeSourceId, beneficiaryId, eventId, cleanDescription };
  }
}
