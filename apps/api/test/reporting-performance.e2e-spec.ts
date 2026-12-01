import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { reportPeriod } from '../src/reporting/reporting.dto.js';
import { configureApp } from '../src/setup.js';

const receiptCount = 10_000;
const itemsPerReceipt = 50;

// Run explicitly on an idle local PostgreSQL/Redis stack. Global setup migrates a disposable schema.
describe.runIf(process.env.MONET_REPORT_BENCHMARK === '1')(
  'reporting performance',
  () => {
    let app: INestApplication;
    let authorization: string;
    const month = reportPeriod({});
    const start = new Date(month.from);
    start.setUTCMonth(start.getUTCMonth() - 59);
    const from = start.toISOString().slice(0, 10);
    const period = new URLSearchParams({ from, to: month.to }).toString();

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = moduleRef.createNestApplication();
      configureApp(app);
      await app.init();
      const db = app.get(PrismaService);
      const actor = await db.user.create({
        data: {
          email: 'report-benchmark@test.invalid',
          passwordHash: 'fixture',
          role: 'ADULT',
        },
      });
      authorization = `Bearer ${await app.get(JwtService).signAsync({ sub: actor.id, role: 'ADULT' })}`;
      const account = await db.account.create({
        data: {
          name: 'Benchmark account',
          type: 'BANK',
          currency: 'EUR',
          openingDate: start,
        },
      });
      const person = await db.person.create({
        data: { name: 'Benchmark beneficiary' },
      });
      const event = await db.event.create({
        data: { name: 'Benchmark event' },
      });
      const categories = await db.category.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      await db.merchant.createMany({
        data: Array.from({ length: 20 }, (_, i) => ({
          name: `Benchmark store ${i}`,
          ico: `M${i}`,
        })),
      });
      const merchants = await db.merchant.findMany({ orderBy: { id: 'asc' } });
      await db.product.createMany({
        data: Array.from({ length: 80 }, (_, i) => ({
          name: `Benchmark product ${i}`,
          categoryId: categories[i % categories.length]!.id,
        })),
      });
      const products = await db.product.findMany({ orderBy: { id: 'asc' } });

      await db.$executeRaw`
      WITH seed AS (
        SELECT n, ${from}::date + ((n - 1) % (${month.to}::date - ${from}::date + 1)) AS day
        FROM generate_series(1, ${receiptCount}::integer) n
      )
      INSERT INTO receipts (id, uid, status, account_id, merchant_id, occurred_on, issued_at,
                            total_amount, imported_by, created_at, updated_at)
      SELECT md5('benchmark-receipt-' || n)::uuid,
             'O-' || upper(md5('benchmark-receipt-' || n)),
             'PROCESSED', ${account.id}::uuid, (${merchants.map((merchant) => merchant.id)}::uuid[])[1 + n % 20],
             day, day + time '10:00', ${itemsPerReceipt}::numeric, ${actor.id}::uuid, day + time '10:00', now()
      FROM seed
    `;
      await db.$executeRaw`
      INSERT INTO transactions (id, type, account_id, amount, currency, amount_eur, account_amount,
                                occurred_on, merchant_id, receipt_id, created_by, updated_at)
      SELECT md5('benchmark-transaction-' || id)::uuid, 'EXPENSE', account_id, total_amount, 'EUR',
             total_amount, total_amount, occurred_on, merchant_id, id, imported_by, now()
      FROM receipts WHERE imported_by = ${actor.id}::uuid
    `;
      await db.$executeRaw`
      INSERT INTO transactions (id, type, account_id, amount, currency, amount_eur, account_amount,
                                occurred_on, created_by, updated_at)
      SELECT md5('benchmark-income-' || n)::uuid, 'INCOME', ${account.id}::uuid, 200, 'EUR',
             200, 200, (${from}::date + n * interval '1 month')::date, ${actor.id}::uuid, now()
      FROM generate_series(0, 59) n
    `;
      await db.$executeRaw`
      INSERT INTO receipt_items (id, receipt_id, position, raw_name, item_type, kind, quantity,
                                 total_price, product_id, beneficiary_id, event_id, updated_at)
      SELECT md5(id || '-' || n)::uuid, id, n, 'Benchmark item', 'K', 'ITEM', 1, 1,
             CASE WHEN n % 7 <> 0 THEN (${products.map((product) => product.id)}::uuid[])[1 + n % 80] END,
             CASE WHEN n % 3 = 0 THEN ${person.id}::uuid END,
             CASE WHEN n % 4 = 0 THEN ${event.id}::uuid END,
             now()
      FROM receipts CROSS JOIN generate_series(1, ${itemsPerReceipt}::integer) n
      WHERE imported_by = ${actor.id}::uuid
    `;
      await db.$executeRaw`
      INSERT INTO inbox_items (id, type, status, entity_type, entity_id)
      SELECT md5('benchmark-inbox-' || i.id)::uuid, 'UNKNOWN_PRODUCT', 'OPEN', 'RECEIPT_ITEM', i.id
      FROM receipt_items i JOIN receipts r ON r.id = i.receipt_id
      WHERE r.imported_by = ${actor.id}::uuid AND i.position = 7
    `;

      expect(
        await db.receiptItem.count({
          where: { receipt: { importedBy: actor.id } },
        }),
      ).toBe(receiptCount * itemsPerReceipt);
    }, 90_000);

    afterAll(async () => {
      await app?.close();
    });

    const measurements = [
      {
        name: 'Dashboard, default month',
        path: '/dashboard/summary',
        budget: 2000,
      },
      {
        name: 'Dashboard, five years',
        path: `/dashboard/summary?${period}`,
        budget: 2000,
      },
      { name: 'Report filters', path: '/reports/filters', budget: 500 },
      {
        name: 'Transactions, page 1',
        path: '/transactions?page=1&pageSize=50',
        budget: 500,
      },
      {
        name: 'Receipts, page 1',
        path: '/receipts?page=1&pageSize=50',
        budget: 500,
      },
      {
        name: 'Inbox, page 1',
        path: '/inbox?status=OPEN&page=1&pageSize=50',
        budget: 500,
      },
    ];

    it.each(measurements)(
      '$name stays within $budget ms',
      async ({ name, path, budget }) => {
        const times: number[] = [];
        for (let i = 0; i < 6; i++) {
          const started = performance.now();
          const response = await request(app.getHttpServer())
            .get('/api/v1' + path)
            .set('Authorization', authorization)
            .expect(200);
          times.push(performance.now() - started);
          if (path === `/dashboard/summary?${period}`) {
            expect(response.body.summary.expenseEur).toBe(
              `${receiptCount * itemsPerReceipt}.00`,
            );
            expect(response.body.breakdowns.monthly).toHaveLength(60);
          }
        }

        const first = times[0]!;
        const sorted = times.slice(1).sort((a, b) => a - b);
        const max = Math.max(...times);
        console.info(
          `${name}: first ${first.toFixed(1)} ms, warm median ${sorted[2]!.toFixed(1)} ms, max ${max.toFixed(1)} ms`,
        );
        expect(max).toBeLessThan(budget);
      },
      20_000,
    );
  },
);
