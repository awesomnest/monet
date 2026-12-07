import { Injectable } from '@nestjs/common';
import { AccountAccessService, fullyReadableTransactions, readableReceipts } from '../accounts/account-access.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { csvCell } from '../common/csv.js';
import { buildZipArchive } from '../common/zip.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { ReportingService } from './reporting.service.js';

const UTF8_BOM = '\uFEFF';
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function toCsv(headers: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((row) => row.map((cell) => csvCell(cell === null || cell === undefined ? '' : String(cell))).join(',')),
  ];
  return UTF8_BOM + lines.join('\r\n') + '\r\n';
}

@Injectable()
export class AnnualExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly accounts: AccountsService,
    private readonly reporting: ReportingService,
  ) {}

  async buildAnnualPack(year: number, locale: 'en' | 'sk', actorId: string): Promise<{ filename: string; buffer: Buffer }> {
    const fromDate = new Date(Date.UTC(year, 0, 1));
    const toDate = new Date(Date.UTC(year, 11, 31));
    const sk = locale === 'sk';

    const scope = await this.access.scope(actorId);

    const [transactions, receipts, receiptItems, specialAccounts, netWorth] = await Promise.all([
      scope.read.length
        ? this.prisma.transaction.findMany({
            where: {
              deletedAt: null,
              occurredOn: { gte: fromDate, lte: toDate },
              ...fullyReadableTransactions(scope.read),
            },
            include: {
              account: { select: { name: true } },
              toAccount: { select: { name: true } },
              category: { select: { nameEn: true, nameSk: true } },
              merchant: { select: { name: true } },
              event: { select: { name: true } },
            },
            orderBy: [{ occurredOn: 'asc' }, { id: 'asc' }],
          })
        : [],
      this.prisma.receipt.findMany({
        where: {
          occurredOn: { gte: fromDate, lte: toDate },
          ...readableReceipts(scope.read),
        },
        include: {
          merchant: { select: { name: true } },
          account: { select: { name: true } },
          transaction: { select: { id: true } },
        },
        orderBy: [{ occurredOn: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.receiptItem.findMany({
        where: {
          receipt: {
            occurredOn: { gte: fromDate, lte: toDate },
            ...readableReceipts(scope.read),
          },
        },
        include: {
          product: { select: { name: true } },
          receipt: { select: { uid: true, occurredOn: true, currency: true, merchant: { select: { name: true } } } },
        },
        orderBy: [{ receipt: { occurredOn: 'asc' } }, { position: 'asc' }],
      }),
      scope.read.length
        ? this.prisma.account.findMany({
            where: { id: { in: scope.read }, type: { in: ['LOAN', 'INVESTMENT'] } },
            orderBy: [{ type: 'asc' }, { name: 'asc' }],
          })
        : [],
      this.reporting.netWorth({ from: `${year}-01`, to: `${year}-12` }, actorId),
    ]);

    const txCsv = toCsv(
      ['date', 'type', 'account', 'to_account', 'amount', 'currency', 'amount_eur', 'category', 'merchant', 'event', 'description', 'affects_balance'],
      transactions.map((t) => [
        isoDate(t.occurredOn),
        t.type,
        t.account.name,
        t.toAccount?.name ?? '',
        t.amount.toFixed(2),
        t.currency,
        t.amountEur.toFixed(2),
        t.category ? (sk ? t.category.nameSk : t.category.nameEn) : '',
        t.merchant?.name ?? '',
        t.event?.name ?? '',
        t.description ?? '',
        t.affectsBalance ? 'true' : 'false',
      ]),
    );

    const receiptsCsv = toCsv(
      ['date', 'uid', 'merchant', 'total_amount', 'currency', 'account', 'transaction_id'],
      receipts.map((r) => [
        r.occurredOn ? isoDate(r.occurredOn) : '',
        r.uid,
        r.merchant?.name ?? '',
        r.totalAmount ? r.totalAmount.toFixed(2) : '',
        r.currency,
        r.account?.name ?? '',
        r.transaction?.id ?? '',
      ]),
    );

    const itemsCsv = toCsv(
      ['date', 'receipt_uid', 'merchant', 'raw_name', 'product', 'quantity', 'total_price', 'currency', 'normalized_unit', 'normalized_unit_price', 'warranty_until'],
      receiptItems.map((i) => [
        i.receipt.occurredOn ? isoDate(i.receipt.occurredOn) : '',
        i.receipt.uid,
        i.receipt.merchant?.name ?? '',
        i.rawName,
        i.product?.name ?? '',
        i.quantity.toFixed(3),
        i.totalPrice.toFixed(2),
        i.receipt.currency,
        i.normalizedUnit ?? '',
        i.normalizedUnitPrice ? i.normalizedUnitPrice.toFixed(4) : '',
        i.warrantyUntil ? isoDate(i.warrantyUntil) : '',
      ]),
    );

    const netWorthCsv = toCsv(
      ['month', 'assets_eur', 'liabilities_eur', 'net_worth_eur', 'liquid_eur', 'investments_eur'],
      netWorth.series.map((p) => [
        p.month,
        p.assetsEur ?? '',
        p.liabilitiesEur ?? '',
        p.netWorthEur ?? '',
        p.liquidEur ?? '',
        p.investmentsEur ?? '',
      ]),
    );

    const specialRows = [];
    for (const acc of specialAccounts) {
      const bal = await this.accounts.balanceAt(acc.id, this.prisma, toDate);
      specialRows.push([
        acc.name,
        acc.type,
        acc.currency,
        bal,
        acc.lenderName ?? '',
        acc.interestRatePct ? acc.interestRatePct.toString() : '',
        acc.maturityDate ? isoDate(acc.maturityDate) : '',
      ]);
    }
    const loansInvCsv = toCsv(
      ['account_name', 'type', 'currency', 'year_end_balance', 'lender_name', 'interest_rate_pct', 'maturity_date'],
      specialRows,
    );

    const readme = [
      `MONET Annual Financial Export Pack — ${year}`,
      `Generated at: ${new Date().toISOString()}`,
      `Locale: ${locale}`,
      `Readable accounts in scope: ${scope.read.length}`,
      `Transactions: ${transactions.length}`,
      `Receipts: ${receipts.length}`,
      `Receipt items: ${receiptItems.length}`,
      '',
      'All CSV files use UTF-8 with BOM and fixed-precision decimals.',
    ].join('\r\n');

    const buffer = buildZipArchive([
      { name: '01-transactions.csv', data: txCsv },
      { name: '02-receipts.csv', data: receiptsCsv },
      { name: '03-receipt-items.csv', data: itemsCsv },
      { name: '04-net-worth-monthly.csv', data: netWorthCsv },
      { name: '05-loans-and-investments.csv', data: loansInvCsv },
      { name: 'README.txt', data: readme },
    ]);

    return { filename: `monet-annual-pack-${year}.zip`, buffer };
  }
}
