import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('MVP3 Slice 1: Investment accounts & market valuations (#159)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let adminPersonId: string;

  const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const call = (actor: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const adminUser = await db.user.create({
      data: { email: `inv-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Investor' } } },
      include: { person: true },
    });
    adminPersonId = adminUser.person!.id;
    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
  });

  afterAll(async () => app?.close());

  it('tracks investment contributions, dividends, fees, market valuation updates, and blocks cards/receipts', async () => {
    const checking = (await call(admin, 'post', '/accounts').send({
      name: 'Inv Checking', type: 'BANK', currency: 'EUR', openingBalance: '2000.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId],
    }).expect(201)).body;
    const etf = (await call(admin, 'post', '/accounts').send({
      name: 'Global ETF Portfolio', type: 'INVESTMENT', currency: 'EUR', openingBalance: '0.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId],
    }).expect(201)).body;
    expect(etf).toMatchObject({ type: 'INVESTMENT', balance: '0.00', investedAmount: '0.00', unrealizedGain: '0.00' });
    expect(checking).toMatchObject({ investedAmount: null, unrealizedGain: null });

    // Transferring €500 from checking to ETF is neutral to income & expense
    await call(admin, 'post', '/transactions/transfer').send({
      accountId: checking.id, toAccountId: etf.id, currency: 'EUR', amount: '500.00', occurredOn: '2026-03-01',
    }).expect(201);
    const afterTransfer = (await call(admin, 'get', `/accounts/${etf.id}`).expect(200)).body;
    expect(afterTransfer).toMatchObject({ balance: '500.00', investedAmount: '500.00', unrealizedGain: '0.00' });

    // Market valuation update to €560 -> unrealized gain = +60.00, excluded from incomeEur
    const preview = (await call(admin, 'get', `/accounts/${etf.id}/balance-preview?date=2026-03-15&bankBalance=560.00`).expect(200)).body;
    expect(preview).toMatchObject({ ledgerBalance: '500.00', bankBalance: '560.00', difference: '60.00' });
    const valuation = (await call(admin, 'post', `/accounts/${etf.id}/reconcile`).send({
      date: '2026-03-15', bankBalance: '560.00', expectedBalance: '500.00', kind: 'VALUATION',
    }).expect(201)).body;
    expect(valuation).toMatchObject({ kind: 'VALUATION', difference: '60.00' });

    const afterValuation = (await call(admin, 'get', `/accounts/${etf.id}`).expect(200)).body;
    expect(afterValuation).toMatchObject({ balance: '560.00', investedAmount: '500.00', unrealizedGain: '60.00' });

    // VALUATION is rejected on non-INVESTMENT accounts
    const bankPreview = (await call(admin, 'get', `/accounts/${checking.id}/balance-preview?date=2026-03-15&bankBalance=1490.00`).expect(200)).body;
    const badValuation = await call(admin, 'post', `/accounts/${checking.id}/reconcile`).send({
      date: '2026-03-15', bankBalance: '1490.00', expectedBalance: bankPreview.ledgerBalance, kind: 'VALUATION',
    }).expect(400);
    expect(badValuation.body.error).toBe('INVESTMENT_ACCOUNT_REQUIRED');

    // Dividend (€15 income) + broker fee (€2 expense) count in reports and leave unrealizedGain unchanged
    await call(admin, 'post', '/transactions/income').send({
      accountId: etf.id, currency: 'EUR', amount: '15.00', occurredOn: '2026-03-20', description: 'Quarterly dividend',
    }).expect(201);
    await call(admin, 'post', '/transactions/expense').send({
      accountId: etf.id, currency: 'EUR', amount: '2.00', occurredOn: '2026-03-20', description: 'Custody fee',
    }).expect(201);

    const afterDivFee = (await call(admin, 'get', `/accounts/${etf.id}`).expect(200)).body;
    expect(afterDivFee).toMatchObject({ balance: '573.00', investedAmount: '513.00', unrealizedGain: '60.00' });

    const report = (await call(admin, 'get', `/reports?from=2026-03-01&to=2026-03-31&accountId=${etf.id}`).expect(200)).body;
    expect(report.totals.incomeEur).toBe('15.00');
    expect(report.totals.expenseEur).toBe('2.00');

    // Adjustment history exposes kind = VALUATION
    const adjustments = (await call(admin, 'get', `/accounts/${etf.id}/adjustments`).expect(200)).body;
    expect(adjustments[0]).toMatchObject({ kind: 'VALUATION', amount: '60.00', bankBalance: '560.00' });

    // Cards and eKasa receipts are blocked on INVESTMENT accounts
    const badDebit = await call(admin, 'post', `/accounts/${etf.id}/payment-instruments`).send({
      label: 'No card', kind: 'DEBIT_CARD',
    }).expect(400);
    expect(badDebit.body.error).toBe('BANK_ACCOUNT_REQUIRED');
    const badCredit = await call(admin, 'post', `/accounts/${etf.id}/payment-instruments`).send({
      label: 'No credit', kind: 'CREDIT_CARD',
    }).expect(400);
    expect(badCredit.body.error).toBe('CREDIT_CARD_ACCOUNT_REQUIRED');

    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId, ico: '11223344', issueDate: '20.03.2026 10:00:00', totalPrice: 5, type: 'PD',
          items: [{ name: 'Snack', itemType: 'K', quantity: 1, price: 5 }],
          organization: { ico: '11223344', name: 'Shop' },
        },
      });
    };
    const badReceipt = await call(admin, 'post', '/receipts').send({
      accountId: etf.id, qrPayload: uid(),
    }).expect(400);
    expect(badReceipt.body.error).toBe('INVALID_EUR_ACCOUNT');
  });
});
