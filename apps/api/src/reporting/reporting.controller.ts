import { CurrentUser, type AuthUser } from '../auth/current-user.js';
import { csvCell } from '../common/csv.js';
import { Controller, Get, Header, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Roles } from '../auth/auth.guard.js';
import { AnnualExportService } from './annual-export.service.js';
import {
  AnalyticsQueryDto,
  AnnualExportQueryDto,
  DashboardQueryDto,
  ComparisonQueryDto,
  ComparisonResponse,
  ExportComparisonQueryDto,
  ExportReportQueryDto,
  InflationQueryDto,
  NetWorthQueryDto,
  PredictionsQueryDto,
  ReportQueryDto,
} from './reporting.dto.js';
import { ReportingService } from './reporting.service.js';

const fallback = {
  category: { en: 'Uncategorized', sk: 'Bez kategórie' },
  merchant: { en: 'No merchant', sk: 'Bez obchodníka' },
  person: { en: 'Household', sk: 'Domácnosť' },
  event: { en: 'No event', sk: 'Bez udalosti' },
};

const impactLabels = {
  CHANGED: { en: 'Changed the balance', sk: 'Zmenilo zostatok' },
  RECORD_ONLY: { en: 'Record only', sk: 'Iba zaznamenané' },
};

@Controller()
@Roles('ADMIN', 'ADULT')
export class ReportingController {
  constructor(
    private readonly reporting: ReportingService,
    private readonly annualExport: AnnualExportService,
  ) {}

  @Get('dashboard/summary')
  @Header('Cache-Control', 'no-store')
  dashboard(@Query() query: DashboardQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.dashboard(query, actor.id);
  }

  @Get('reports')
  @Header('Cache-Control', 'no-store')
  report(@Query() query: ReportQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.report(query, actor.id);
  }

  @Get('reports/filters')
  @Header('Cache-Control', 'no-store')
  filters(@CurrentUser() actor: AuthUser) {
    return this.reporting.filterOptions(actor.id);
  }

  @Get('reports/net-worth')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Current Net Worth snapshot and monthly Assets vs. Liabilities history' })
  netWorth(@Query() query: NetWorthQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.netWorth(query, actor.id);
  }

  @Get('reports/inflation')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Expenditure-weighted personal inflation index from mapped receipt prices' })
  inflation(@Query() query: InflationQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.inflation(query, actor.id);
  }

  @Get('reports/predictions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Deterministic month-end budget pacing, recurring bills, and forward cash-flow forecast' })
  predictions(@Query() query: PredictionsQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.predictions(query, actor.id);
  }

  @Get('reports/analytics')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Savings rate & emergency runway, cross-shop basket comparison, and YoY volume-vs-price analytics' })
  analytics(@Query() query: AnalyticsQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.analytics(query, actor.id);
  }

  @Get('reports/comparison')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Compare account-scoped income sources or receipt purchases across two months' })
  @ApiOkResponse({ type: ComparisonResponse })
  comparison(@Query() query: ComparisonQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reporting.comparison(query, actor.id);
  }

  @Get('reports/comparison/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="monet-month-comparison.csv"')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'Month comparison dataset as CSV', content: { 'text/csv': { schema: { type: 'string' } } } })
  async exportComparison(@Query() query: ExportComparisonQueryDto, @CurrentUser() actor: AuthUser) {
    const { rows, totals, previous, current, grouping, groupId } = await this.reporting.comparison(query, actor.id);
    const fallbackLabel = grouping === 'incomeSource'
      ? { en: 'Unassigned income', sk: 'Nepriradený príjem' }
      : groupId ? { en: 'Adjustments and unlinked items', sk: 'Úpravy a nepriradené položky' } : fallback.category;
    const headers = ['id', 'name', 'previous_from', 'previous_to', 'current_from', 'current_to', 'previous_eur', 'current_eur', 'change_eur'];
    const dates = [previous.from, previous.to, current.from, current.to];
    const cells = rows.map((row) => [row.id ?? '', row[query.locale === 'sk' ? 'nameSk' : 'nameEn'] ?? fallbackLabel[query.locale],
      ...dates, row.previousEur, row.currentEur, row.changeEur]);
    cells.push(['total', query.locale === 'sk' ? 'Spolu' : 'Total', ...dates, totals.previousEur, totals.currentEur, totals.changeEur]);
    // The last three cells are exact decimal output owned by the report, including signed differences.
    return [headers.map(csvCell).join(','), ...cells.map((row) => row.map((value, column) =>
      column < 6 ? csvCell(value) : `"${value}"`).join(','))].join('\r\n') + '\r\n';
  }

  @Get('reports/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="monet-report.csv"')
  @Header('Cache-Control', 'no-store')
  async exportReport(@Query() query: ExportReportQueryDto, @CurrentUser() actor: AuthUser) {
    const { breakdown, locale } = query;
    const { breakdowns } = await this.reporting.report(query, actor.id);
    const rows =
      breakdown === 'monthly'
        ? [
            ['month', 'income_eur', 'expense_eur'],
            ...breakdowns.monthly.map(({ month, incomeEur, expenseEur }) => [
              month,
              incomeEur,
              expenseEur,
            ]),
          ]
        : breakdown === 'balanceImpact'
        ? [
            ['balance_impact', 'income_eur', 'expense_eur'],
            ...breakdowns.balanceImpact.map((row) => [
              impactLabels[row.id === 'CHANGED' ? 'CHANGED' : 'RECORD_ONLY'][locale], row.incomeEur ?? '0.00', row.expenseEur,
            ]),
          ]
        : [
            ['name', 'expense_eur'],
            ...breakdowns[breakdown].map((row) => [
              row[locale === 'sk' ? 'nameSk' : 'nameEn'] ??
                fallback[breakdown][locale],
              row.expenseEur,
            ]),
          ];
    return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  @Get('reports/annual-export')
  @Header('Content-Type', 'application/zip')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download a permission-scoped annual ZIP pack of UTF-8 CSV reports' })
  async exportAnnualPack(
    @Query() query: AnnualExportQueryDto,
    @CurrentUser() actor: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const year = query.year ?? new Date().getUTCFullYear();
    const { filename, buffer } = await this.annualExport.buildAnnualPack(year, query.locale, actor.id);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
