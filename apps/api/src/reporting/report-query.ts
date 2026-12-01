import { Prisma } from '../generated/prisma/client.js';
import type { IncomeSourceKind } from '../generated/prisma/enums.js';
import type { Breakdown, ComparisonKind, ReportFilters } from './reporting.dto.js';

export interface ReportRow {
  dimension: Breakdown | 'total';
  id: string | null;
  nameEn: string | null;
  nameSk: string | null;
  month: string | null;
  incomeEur: string;
  expenseEur: string | null;
}

function reportEntries(
  filters: ReportFilters,
  readableAccountIds: string[],
  kind?: ComparisonKind,
) {
  const {
    from,
    to,
    accountId,
    personId,
    categoryId,
    merchantId,
    eventId,
    tagId,
    balanceImpact,
  } = filters;
  const beneficiary =
    personId === 'household'
      ? Prisma.sql`AND e.beneficiary_id IS NULL`
      : personId
        ? Prisma.sql`AND e.beneficiary_id = ${personId}::uuid`
        : Prisma.empty;
  const tag = tagId
    ? Prisma.sql`
    AND (
      e.transaction_id IN (SELECT entity_id FROM tagged WHERE entity_type = 'TRANSACTION')
      OR e.item_id IN (SELECT entity_id FROM tagged WHERE entity_type = 'RECEIPT_ITEM')
      OR e.event_id IN (SELECT entity_id FROM tagged WHERE entity_type = 'EVENT')
    )`
    : Prisma.empty;

  // Booked transactions own the reporting totals. Their receipt lines allocate those totals
  // to dimensions. Any difference, including cent rounding, becomes an uncategorized entry.
  const population = kind === 'incomeSource' ? Prisma.sql`AND t.type = 'INCOME'`
    : kind === 'receiptCategory' ? Prisma.sql`AND t.type = 'EXPENSE' AND t.receipt_id IS NOT NULL` : Prisma.empty;
  return Prisma.sql`
    WITH booked AS MATERIALIZED (
      SELECT t.id, t.type, t.amount, t.amount_eur, t.receipt_id, t.category_id, t.affects_balance,
             t.beneficiary_id, COALESCE(t.merchant_id, r.merchant_id) AS merchant_id, t.event_id, t.income_source_id,
             date_trunc('month', t.occurred_on::timestamp)::date AS month
      FROM transactions t
      LEFT JOIN receipts r ON r.id = t.receipt_id
      WHERE t.deleted_at IS NULL
        AND t.account_id = ANY(${readableAccountIds}::uuid[]) AND t.type IN ('INCOME', 'EXPENSE')
        AND t.occurred_on BETWEEN ${from}::date AND ${to}::date
        ${population}
        ${balanceImpact ? Prisma.sql`AND t.affects_balance = ${balanceImpact === 'CHANGED'}` : Prisma.empty}
        ${accountId ? Prisma.sql`AND t.account_id = ${accountId}::uuid` : Prisma.empty}
        ${merchantId ? Prisma.sql`AND COALESCE(t.merchant_id, r.merchant_id) = ${merchantId}::uuid` : Prisma.empty}
    ), item_discounts AS (
      SELECT d.target_item_id AS item_id, -sum(d.amount) AS delta
      FROM receipt_item_discount_allocations d
      JOIN booked t ON t.receipt_id = d.receipt_id
      GROUP BY d.target_item_id
      UNION ALL
      SELECT d.discount_item_id AS item_id, sum(d.amount) AS delta
      FROM receipt_item_discount_allocations d
      JOIN booked t ON t.receipt_id = d.receipt_id
      GROUP BY d.discount_item_id
    ), discount_deltas AS (
      SELECT item_id, sum(delta) AS delta
      FROM item_discounts
      GROUP BY item_id
    ), receipt_lines AS MATERIALIZED (
      SELECT t.id AS transaction_id, i.id AS item_id, t.type, t.month, t.merchant_id, t.affects_balance,
             p.category_id, i.beneficiary_id, i.event_id, t.income_source_id, p.id AS product_id,
             CASE WHEN t.amount = t.amount_eur
                    THEN COALESCE(i.reviewed_total_price, i.total_price) + COALESCE(dd.delta, 0)
                  ELSE round((COALESCE(i.reviewed_total_price, i.total_price) + COALESCE(dd.delta, 0)) * t.amount_eur / t.amount, 2) END AS amount_eur
      FROM booked t
      JOIN receipt_items i ON i.receipt_id = t.receipt_id
      LEFT JOIN discount_deltas dd ON dd.item_id = i.id
      LEFT JOIN products p ON p.id = i.product_id AND i.kind = 'ITEM'
      WHERE t.type = 'EXPENSE'
    ), line_totals AS (
      SELECT transaction_id, sum(amount_eur) AS amount_eur
      FROM receipt_lines
      GROUP BY transaction_id
    ), entries AS (
      SELECT * FROM receipt_lines
      UNION ALL
      SELECT t.id, NULL::uuid, t.type, t.month, t.merchant_id, t.affects_balance,
             CASE WHEN t.receipt_id IS NULL THEN t.category_id END,
             t.beneficiary_id, t.event_id, t.income_source_id, NULL::uuid, t.amount_eur - COALESCE(s.amount_eur, 0)
      FROM booked t
      LEFT JOIN line_totals s ON s.transaction_id = t.id
      WHERE s.transaction_id IS NULL OR t.amount_eur <> s.amount_eur
    )${
      tagId
        ? Prisma.sql`, tagged AS (
      SELECT a.entity_type, a.entity_id
      FROM tag_assignments a
      JOIN tags t ON t.id = a.tag_id AND t.deleted_at IS NULL
      WHERE a.tag_id = ${tagId}::uuid
    )`
        : Prisma.empty
    }, scoped AS (
      SELECT e.* FROM entries e
      WHERE true
        ${beneficiary}
        ${categoryId ? Prisma.sql`AND e.category_id = ${categoryId}::uuid` : Prisma.empty}
        ${eventId ? Prisma.sql`AND e.event_id = ${eventId}::uuid` : Prisma.empty}
        ${tag}
    )`;
}

export function reportRows(db: Prisma.TransactionClient, filters: ReportFilters, readableAccountIds: string[]) {
  return db.$queryRaw<ReportRow[]>`
    ${reportEntries(filters, readableAccountIds)}, combined AS (
      -- Roll up matching allocations once before computing the individual breakdowns.
      SELECT type, month, category_id, merchant_id, beneficiary_id, event_id, affects_balance,
             sum(amount_eur) AS amount_eur
      FROM scoped
      GROUP BY type, month, category_id, merchant_id, beneficiary_id, event_id, affects_balance
    ), grouped AS (
      SELECT e.month, e.category_id, e.merchant_id, e.beneficiary_id, e.event_id, e.affects_balance,
             CASE
               WHEN GROUPING(e.month) = 0 THEN 'monthly'
               WHEN GROUPING(e.category_id) = 0 THEN 'category'
               WHEN GROUPING(e.merchant_id) = 0 THEN 'merchant'
               WHEN GROUPING(e.beneficiary_id) = 0 THEN 'person'
               WHEN GROUPING(e.event_id) = 0 THEN 'event'
               WHEN GROUPING(e.affects_balance) = 0 THEN 'balanceImpact'
               ELSE 'total'
             END AS dimension,
             sum(e.amount_eur) FILTER (WHERE e.type = 'INCOME') AS income_eur,
             sum(e.amount_eur) FILTER (WHERE e.type = 'EXPENSE') AS expense_eur
      FROM combined e
      GROUP BY GROUPING SETS ((e.month), (e.category_id), (e.merchant_id), (e.beneficiary_id), (e.event_id), (e.affects_balance), ())
    )
    SELECT g.dimension,
           CASE WHEN g.dimension = 'balanceImpact' THEN
             CASE WHEN g.affects_balance THEN 'CHANGED' ELSE 'RECORD_ONLY' END
             ELSE COALESCE(g.category_id, g.merchant_id, g.beneficiary_id, g.event_id)::text END AS id,
           COALESCE(c.name_en, m.name, p.name, ev.name) AS "nameEn",
           COALESCE(c.name_sk, m.name, p.name, ev.name) AS "nameSk",
           to_char(g.month, 'YYYY-MM') AS month,
           COALESCE(g.income_eur, 0)::numeric(40, 2)::text AS "incomeEur",
           g.expense_eur::numeric(40, 2)::text AS "expenseEur"
    FROM grouped g
    LEFT JOIN categories c ON c.id = g.category_id
    LEFT JOIN merchants m ON m.id = g.merchant_id
    LEFT JOIN persons p ON p.id = g.beneficiary_id
    LEFT JOIN events ev ON ev.id = g.event_id
    WHERE g.dimension IN ('monthly', 'total', 'balanceImpact') OR g.expense_eur IS NOT NULL
    ORDER BY g.dimension, g.month, g.expense_eur DESC, "nameEn", id
  `;
}

export interface ComparisonAmount {
  id: string | null;
  nameEn: string | null;
  nameSk: string | null;
  kind: IncomeSourceKind | null;
  archived: boolean;
  amountEur: string;
}

export function comparisonAmounts(db: Prisma.TransactionClient, filters: ReportFilters, read: string[], grouping: ComparisonKind, groupId?: string) {
  const key = grouping === 'incomeSource' ? Prisma.sql`income_source_id` : groupId ? Prisma.sql`product_id` : Prisma.sql`category_id`;
  const group = groupId === 'uncategorized' ? Prisma.sql`WHERE category_id IS NULL`
    : groupId ? Prisma.sql`WHERE category_id = ${groupId}::uuid` : Prisma.empty;
  const names = grouping === 'incomeSource'
    ? Prisma.sql`i.label AS "nameEn", i.label AS "nameSk", i.kind, i.archived_at IS NOT NULL AS archived`
    : groupId ? Prisma.sql`p.name AS "nameEn", p.name AS "nameSk", NULL AS kind, false AS archived`
      : Prisma.sql`c.name_en AS "nameEn", c.name_sk AS "nameSk", NULL AS kind, false AS archived`;
  const labels = grouping === 'incomeSource'
    ? Prisma.sql`LEFT JOIN income_sources i ON i.id = totals.id AND i.account_id = ANY(${read}::uuid[])`
    : groupId ? Prisma.sql`LEFT JOIN products p ON p.id = totals.id` : Prisma.sql`LEFT JOIN categories c ON c.id = totals.id`;
  return db.$queryRaw<ComparisonAmount[]>`
    ${reportEntries(filters, read, grouping)}, totals AS (
      SELECT ${key} AS id, sum(amount_eur)::numeric(40,2)::text AS "amountEur"
      FROM scoped ${group} GROUP BY ${key}
    )
    SELECT totals.id::text, totals."amountEur", ${names} FROM totals ${labels}
  `;
}
