import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('MVP3 Slice 2: Loan accounts & atomic split payments (#160)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let reader: string;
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
      data: { email: `loan-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Borrower' } } },
      include: { person: true },
    });
    const readUser = await db.user.create({
      data: { email: `loan-read-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Viewer' } } },
      include: { person: true },
    });
    adminPersonId = adminUser.person!.id;
    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    reader = 'Bearer ' + await jwt.signAsync({ sub: readUser.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('tracks loan metadata, records atomic split principal/interest repayments, updates payoff balance, and blocks cards/receipts', async () => {
    const checking = (await call(admin, 'post', '/accounts').send({
      name: 'Loan Checking', type: 'BANK', currency: 'EUR', openingBalance: '3000.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], othersAccess: 'READ',
    }).expect(201)).body;
    const usdBank = (await call(admin, 'post', '/accounts').send({
      name: 'USD Bank', type: 'BANK', currency: 'USD', openingBalance: '500.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId],
    }).expect(201)).body;
    const category = (await call(admin, 'post', '/categories').send({
      nameEn: 'Mortgage interest', nameSk: 'Úroky z hypotéky',
    }).expect(201)).body;

    // Loan terms are rejected on non-LOAN accounts
    const badTerms = await call(admin, 'post', '/accounts').send({
      name: 'Bad terms bank', type: 'BANK', currency: 'EUR', openingBalance: '0.00', openingDate: '2026-01-01',
      loan: { lenderName: 'SLSP', originalPrincipal: '10000.00' },
    }).expect(400);
    expect(badTerms.body.error).toBe('LOAN_ACCOUNT_REQUIRED');

    // Create LOAN account with negative opening balance and optional terms
    const mortgage = (await call(admin, 'post', '/accounts').send({
      name: 'Home Mortgage',
      type: 'LOAN',
      currency: 'EUR',
      openingBalance: '-120000.00',
      openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId],
      othersAccess: 'READ',
      loan: {
        lenderName: 'SLSP',
        originalPrincipal: '150000.00',
        interestRatePct: '3.89',
        maturityDate: '2046-01-01',
        monthlyPayment: '650.00',
      },
    }).expect(201)).body;
    expect(mortgage).toMatchObject({
      type: 'LOAN',
      balance: '-120000.00',
      loan: {
        lenderName: 'SLSP',
        originalPrincipal: '150000.00',
        interestRatePct: '3.89',
        maturityDate: '2046-01-01',
        monthlyPayment: '650.00',
      },
    });

    // Read-only user cannot post loan payments
    await call(reader, 'post', `/accounts/${mortgage.id}/loan-payments`).send({
      fromAccountId: checking.id, occurredOn: '2026-04-15', principalAmount: '450.00', interestAmount: '200.00',
    }).expect(403);

    // Different currency source is rejected
    const badCurrency = await call(admin, 'post', `/accounts/${mortgage.id}/loan-payments`).send({
      fromAccountId: usdBank.id, occurredOn: '2026-04-15', principalAmount: '450.00',
    }).expect(400);
    expect(badCurrency.body.error).toBe('LOAN_PAYMENT_CURRENCY_MISMATCH');

    // Atomic split payment: €450 principal transfer + €200 interest expense
    const split = (await call(admin, 'post', `/accounts/${mortgage.id}/loan-payments`).send({
      fromAccountId: checking.id,
      occurredOn: '2026-04-15',
      principalAmount: '450.00',
      interestAmount: '200.00',
      categoryId: category.id,
      description: 'April installment',
    }).expect(201)).body;
    expect(split).toMatchObject({
      id: mortgage.id,
      principalAmount: '450.00',
      interestAmount: '200.00',
      loanBalance: '-119550.00',
      sourceBalance: '2350.00',
    });
    expect(split.principalTransactionId).toBeTruthy();
    expect(split.interestTransactionId).toBeTruthy();
    expect(split.loanPaymentGroupId).toBeTruthy();

    // Reports count ONLY the €200 interest as expense, never the €450 principal transfer
    const report = (await call(admin, 'get', `/reports?from=2026-04-01&to=2026-04-30&accountId=${checking.id}`).expect(200)).body;
    expect(report.totals.expenseEur).toBe('200.00');
    expect(report.totals.incomeEur).toBe('0.00');

    // Principal-only payoff brings a small loan to 0.00
    const carLoan = (await call(admin, 'post', '/accounts').send({
      name: 'Car Loan', type: 'LOAN', currency: 'EUR', openingBalance: '-250.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], loan: { originalPrincipal: '1000.00' },
    }).expect(201)).body;
    const payoff = (await call(admin, 'post', `/accounts/${carLoan.id}/loan-payments`).send({
      fromAccountId: checking.id, occurredOn: '2026-04-20', principalAmount: '250.00', interestAmount: '0.00',
    }).expect(201)).body;
    expect(payoff.principalTransactionId).toBeTruthy();
    expect(payoff.interestTransactionId).toBeNull();
    expect(payoff.loanBalance).toBe('0.00');
    expect(payoff.sourceBalance).toBe('2100.00');

    // Cards and eKasa receipts are blocked on LOAN accounts
    await call(admin, 'post', `/accounts/${mortgage.id}/payment-instruments`).send({
      label: 'No card', kind: 'DEBIT_CARD',
    }).expect(400);
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId, ico: '22334455', issueDate: '20.04.2026 10:00:00', totalPrice: 5, type: 'PD',
          items: [{ name: 'Item', itemType: 'K', quantity: 1, price: 5 }],
          organization: { ico: '22334455', name: 'Shop' },
        },
      });
    };
    const badReceipt = await call(admin, 'post', '/receipts').send({
      accountId: mortgage.id, qrPayload: uid(),
    }).expect(400);
    expect(badReceipt.body.error).toBe('INVALID_EUR_ACCOUNT');
  });
});
