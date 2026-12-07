import { BALANCE_IMPACT, type BalanceImpact } from '../accounts/accounts.dto.js';
import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min, ValidateIf } from 'class-validator';
import { CALENDAR_DATE, parseCalendarDate } from '../common/calendar-date.js';
import type { IncomeSourceKind } from '../generated/prisma/enums.js';

export const BREAKDOWNS = [
  'category',
  'merchant',
  'person',
  'event',
  'monthly',
  'balanceImpact',
] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];

export class DashboardQueryDto {
  @ApiPropertyOptional({ enum: BALANCE_IMPACT })
  @IsOptional() @IsIn(BALANCE_IMPACT) balanceImpact?: BalanceImpact;
  @ApiPropertyOptional({ format: 'date' })
  @IsOptional() @Matches(CALENDAR_DATE) from?: string;
  @ApiPropertyOptional({ format: 'date' })
  @IsOptional() @Matches(CALENDAR_DATE) to?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() accountId?: string;
  @ApiPropertyOptional({ description: 'Person UUID or household' })
  @IsOptional()
  @ValidateIf((_, value) => value !== 'household')
  @IsUUID()
  personId?: string;
}

export class ReportQueryDto extends DashboardQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() merchantId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() eventId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() tagId?: string;
}

export class ExportReportQueryDto extends ReportQueryDto {
  @IsIn(BREAKDOWNS) breakdown!: Breakdown;
  @IsOptional() @IsIn(['en', 'sk']) locale: 'en' | 'sk' = 'en';
}

export const COMPARISON_KINDS = ['incomeSource', 'receiptCategory'] as const;
export type ComparisonKind = (typeof COMPARISON_KINDS)[number];

export class ComparisonQueryDto extends OmitType(ReportQueryDto, ['from', 'to'] as const) {
  @ApiProperty({ description: 'Month in Europe/Bratislava', example: '2026-10' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month!: string;

  @ApiProperty({ enum: COMPARISON_KINDS })
  @IsIn(COMPARISON_KINDS) grouping!: ComparisonKind;

  @ApiPropertyOptional({ description: 'Receipt category UUID or uncategorized, for a product drill-down' })
  @IsOptional() @ValidateIf((_, value) => value !== 'uncategorized') @IsUUID() groupId?: string;
}

export class ExportComparisonQueryDto extends ComparisonQueryDto {
  @ApiPropertyOptional({ enum: ['en', 'sk'], default: 'en' })
  @IsOptional() @IsIn(['en', 'sk']) locale: 'en' | 'sk' = 'en';
}

export type ReportPeriod = { from: string; to: string };
export type ReportFilters = ReportQueryDto & ReportPeriod;

export function bratislavaToday(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeZone: 'Europe/Bratislava',
  }).format(new Date());
}

export function reportPeriod(query: DashboardQueryDto): ReportPeriod {
  if (query.from !== undefined || query.to !== undefined) {
    const { from, to } = query;
    if (
      !from ||
      !to ||
      !parseCalendarDate(from) ||
      !parseCalendarDate(to) ||
      from > to
    ) {
      throw new BadRequestException();
    }
    return { from, to };
  }

  return monthPeriod(bratislavaToday().slice(0, 7));
}

export function monthPeriod(month: string): ReportPeriod {
  const from = `${month}-01`;
  const end = new Date(`${from}T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { from, to: end.toISOString().slice(0, 10) };
}

export class ComparisonPeriod {
  @ApiProperty({ example: '2026-10' }) month!: string;
  @ApiProperty({ format: 'date' }) from!: string;
  @ApiProperty({ format: 'date' }) to!: string;
}

export function comparisonPeriods(month: string, today = bratislavaToday()): { previous: ComparisonPeriod; current: ComparisonPeriod } {
  const currentMonth = today.slice(0, 7);
  if (month < '0001-02' || month > currentMonth || !parseCalendarDate(`${month}-01`)) {
    throw new BadRequestException();
  }
  const current = { month, ...monthPeriod(month) };
  const end = new Date(`${current.from}T00:00:00Z`);
  end.setUTCDate(0);
  const previousMonth = end.toISOString().slice(0, 7);
  const previous = { month: previousMonth, ...monthPeriod(previousMonth) };
  if (month === currentMonth) {
    const days = String(Math.min(Number(today.slice(-2)), end.getUTCDate())).padStart(2, '0');
    current.to = `${month}-${days}`;
    previous.to = `${previousMonth}-${days}`;
  }
  return { previous, current };
}

export class ComparedAmounts {
  @ApiProperty({ type: String, example: '100.00' }) previousEur!: string;
  @ApiProperty({ type: String, example: '75.00' }) currentEur!: string;
  @ApiProperty({ type: String, example: '-25.00' }) changeEur!: string;
}

export class ComparedRow extends ComparedAmounts {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty({ type: String, nullable: true }) nameEn!: string | null;
  @ApiProperty({ type: String, nullable: true }) nameSk!: string | null;
  @ApiProperty({ type: String, nullable: true }) kind!: IncomeSourceKind | null;
  @ApiProperty() archived!: boolean;
}

export class ComparisonResponse {
  @ApiProperty({ enum: COMPARISON_KINDS }) grouping!: ComparisonKind;
  @ApiProperty({ type: String, nullable: true }) groupId!: string | null;
  @ApiProperty({ type: ComparisonPeriod }) previous!: ComparisonPeriod;
  @ApiProperty({ type: ComparisonPeriod }) current!: ComparisonPeriod;
  @ApiProperty({ type: ComparedAmounts }) totals!: ComparedAmounts;
  @ApiProperty({ type: [ComparedRow] }) rows!: ComparedRow[];
}

export function reportFilters(query: ReportQueryDto, { from, to } = reportPeriod(query)): ReportFilters {
  const { accountId, personId, categoryId, merchantId, eventId, tagId, balanceImpact } = query;
  return {
    from,
    to,
    accountId,
    personId,
    categoryId,
    merchantId,
    eventId,
    tagId,
    balanceImpact,
  };
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_NET_WORTH_MONTHS = 60;

export class NetWorthQueryDto {
  @ApiPropertyOptional({ description: 'Start month (YYYY-MM)', example: '2026-01' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  from?: string;

  @ApiPropertyOptional({ description: 'End month (YYYY-MM)', example: '2026-11' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  to?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter to accounts owned by this person' })
  @IsOptional()
  @IsUUID()
  personId?: string;

  @ApiPropertyOptional({ description: 'Include archived accounts for historical continuity (default true)', default: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return undefined;
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return value;
  })
  @IsBoolean()
  includeArchived?: boolean;
}

export function shiftMonth(month: string, delta: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function netWorthMonths(
  query: NetWorthQueryDto,
  today = bratislavaToday(),
): { from: string; to: string; today: string; months: { month: string; date: string }[] } {
  const currentMonth = today.slice(0, 7);
  const to = query.to ?? currentMonth;
  const from = query.from ?? shiftMonth(to, -11);

  if (
    from < '0001-01' ||
    to > currentMonth ||
    from > to ||
    !parseCalendarDate(`${from}-01`) ||
    !parseCalendarDate(`${to}-01`)
  ) {
    throw new BadRequestException({ error: 'VALIDATION_FAILED', message: 'Invalid net worth month range' });
  }

  const months: { month: string; date: string }[] = [];
  let cursor = from;
  while (cursor <= to) {
    if (months.length >= MAX_NET_WORTH_MONTHS) {
      throw new BadRequestException({ error: 'VALIDATION_FAILED', message: 'Net worth range exceeds 60 months' });
    }
    months.push({
      month: cursor,
      date: cursor === currentMonth ? today : monthPeriod(cursor).to,
    });
    cursor = shiftMonth(cursor, 1);
  }

  return { from, to, today, months };
}

export const INFLATION_PRESETS = ['yoy', 'halfYear', 'quarter', 'custom'] as const;
export type InflationPreset = (typeof INFLATION_PRESETS)[number];

export class InflationQueryDto {
  @ApiPropertyOptional({ enum: INFLATION_PRESETS, default: 'yoy' })
  @IsOptional()
  @IsIn(INFLATION_PRESETS)
  preset?: InflationPreset;

  @ApiPropertyOptional({ description: 'Base period start month (YYYY-MM)' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  baseFrom?: string;

  @ApiPropertyOptional({ description: 'Base period end month (YYYY-MM)' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  baseTo?: string;

  @ApiPropertyOptional({ description: 'Comparison period start month (YYYY-MM)' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  compareFrom?: string;

  @ApiPropertyOptional({ description: 'Comparison period end month (YYYY-MM)' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  compareTo?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  merchantId?: string;
}

export interface InflationPeriodWindow {
  from: string;
  to: string;
  fromDate: string;
  toDate: string;
}

export function inflationWindows(
  query: InflationQueryDto,
  today = bratislavaToday(),
): {
  preset: InflationPreset;
  base: InflationPeriodWindow;
  compare: InflationPeriodWindow;
  months: string[];
} {
  const currentMonth = today.slice(0, 7);
  const hasCustomBounds = Boolean(query.baseFrom || query.baseTo || query.compareFrom || query.compareTo);
  const preset: InflationPreset = hasCustomBounds ? 'custom' : (query.preset ?? 'yoy');

  let baseFrom: string;
  let baseTo: string;
  let compareFrom: string;
  let compareTo: string;

  if (preset === 'custom') {
    if (!query.baseFrom || !query.baseTo || !query.compareFrom || !query.compareTo) {
      throw new BadRequestException({
        error: 'VALIDATION_FAILED',
        message: 'Custom inflation range requires baseFrom, baseTo, compareFrom, and compareTo',
      });
    }
    baseFrom = query.baseFrom;
    baseTo = query.baseTo;
    compareFrom = query.compareFrom;
    compareTo = query.compareTo;
  } else if (preset === 'halfYear') {
    compareTo = currentMonth;
    compareFrom = shiftMonth(currentMonth, -2);
    baseTo = shiftMonth(currentMonth, -6);
    baseFrom = shiftMonth(currentMonth, -8);
  } else if (preset === 'quarter') {
    compareTo = currentMonth;
    compareFrom = shiftMonth(currentMonth, -2);
    baseTo = shiftMonth(currentMonth, -3);
    baseFrom = shiftMonth(currentMonth, -5);
  } else {
    // YoY: latest 3 months vs same 3 months one year earlier
    compareTo = currentMonth;
    compareFrom = shiftMonth(currentMonth, -2);
    baseTo = shiftMonth(currentMonth, -12);
    baseFrom = shiftMonth(currentMonth, -14);
  }

  const valid =
    baseFrom >= '0001-01' &&
    compareFrom >= '0001-01' &&
    baseFrom <= baseTo &&
    compareFrom <= compareTo &&
    compareTo <= currentMonth &&
    baseTo <= currentMonth &&
    parseCalendarDate(`${baseFrom}-01`) &&
    parseCalendarDate(`${baseTo}-01`) &&
    parseCalendarDate(`${compareFrom}-01`) &&
    parseCalendarDate(`${compareTo}-01`);

  if (!valid) {
    throw new BadRequestException({ error: 'VALIDATION_FAILED', message: 'Invalid inflation comparison range' });
  }

  const startMonth = baseFrom < compareFrom ? baseFrom : compareFrom;
  const endMonth = baseTo > compareTo ? baseTo : compareTo;
  const months: string[] = [];
  let cursor = startMonth;
  while (cursor <= endMonth) {
    if (months.length >= MAX_NET_WORTH_MONTHS) {
      throw new BadRequestException({ error: 'VALIDATION_FAILED', message: 'Inflation range exceeds 60 months' });
    }
    months.push(cursor);
    cursor = shiftMonth(cursor, 1);
  }

  const toWindow = (from: string, to: string): InflationPeriodWindow => ({
    from,
    to,
    fromDate: `${from}-01`,
    toDate: to === currentMonth ? today : monthPeriod(to).to,
  });

  return {
    preset,
    base: toWindow(baseFrom, baseTo),
    compare: toWindow(compareFrom, compareTo),
    months,
  };
}

export class PredictionsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 6, default: 3, description: 'Forward forecast horizon in months' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(6)
  months = 3;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  accountId?: string;
}

export class AnalyticsQueryDto {
  @ApiPropertyOptional({ minimum: 6, maximum: 24, default: 12, description: 'Months of savings-rate history' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(6)
  @Max(24)
  months = 12;

  @ApiPropertyOptional({ minimum: 30, maximum: 365, default: 180, description: 'Lookback days for cross-shop basket comparison' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(365)
  basketDays = 180;

  @ApiPropertyOptional({ format: 'uuid', description: 'Optional account owner filter' })
  @IsOptional()
  @IsUUID()
  personId?: string;
}

export class AnnualExportQueryDto {
  @ApiPropertyOptional({ minimum: 2000, maximum: 2100, example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({ enum: ['en', 'sk'], default: 'en' })
  @IsOptional()
  @IsIn(['en', 'sk'])
  locale: 'en' | 'sk' = 'en';
}





