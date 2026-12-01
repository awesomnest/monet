import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('MVP3 Slice 3: Net Worth reporting (#161, #158)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let personA: string;
  let personB: string;
  let fxPerson: string;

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

    const userA = await db.user.create({
      data: { email: `nw-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'NW Adult A' } } },
      include: { person: true },
    });
    const userB = await db.user.create({
      data: { email: `nw-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'NW Adult B' } } },
      include: { person: true },
    });
    const fxUser = await db.user.create({
      data: { email: `nw-fx-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: `NW FX ${run}` } } },
      include: { person: true },
    });

    personA = userA.person!.id;
    personB = userB.person!.id;
    fxPerson = fxUser.person!.id;
    adultA = 'Bearer ' + await jwt.signAsync({ sub: userA.id, role: 'ADMIN' });
    adultB = 'Bearer ' + await jwt.signAsync({ sub: userB.id, role: 'ADULT' });
  });

  afterAll(async () => {
    await db?.exchangeRate.deleteMany({
      where: { currency: 'HUF', rateDate: { lte: new Date('2020-04-30T00:00:00Z') }, source: 'ECB' },
    });
    await app?.close();
  });

  it('tracks monthly Net Worth across all 6 account types, valuations, mortgage splits, credit cards, FX rates, and privacy', async () => {
    // 1. Create accounts across all 6 types owned by personA
    const checking = (await call(adultA, 'post', '/accounts').send({
      name: 'NW Checking', type: 'BANK', currency: 'EUR', openingBalance: '2000.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const cash = (await call(adultA, 'post', '/accounts').send({
      name: 'NW Cash', type: 'CASH', currency: 'EUR', openingBalance: '100.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const savings = (await call(adultA, 'post', '/accounts').send({
      name: 'NW Savings', type: 'SAVINGS', currency: 'EUR', openingBalance: '400.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const etf = (await call(adultA, 'post', '/accounts').send({
      name: 'NW ETF', type: 'INVESTMENT', currency: 'EUR', openingBalance: '0.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const cc = (await call(adultA, 'post', '/accounts').send({
      name: 'NW Visa', type: 'CREDIT_CARD', currency: 'EUR', openingBalance: '0.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const loan = (await call(adultA, 'post', '/accounts').send({
      name: 'NW Mortgage', type: 'LOAN', currency: 'EUR', openingBalance: '-10000.00', openingDate: '2025-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
      loan: { lenderName: 'SLSP', originalPrincipal: '10000.00', interestRatePct: '3.5', monthlyPayment: '650.00' },
    }).expect(201)).body;

    // Feb 2025: transfer €500 Checking -> ETF (net worth unchanged), then VALUATION to €560 (+€60 net worth)
    await call(adultA, 'post', '/transactions/transfer').send({
      accountId: checking.id, toAccountId: etf.id, currency: 'EUR',
      amount: '500.00', occurredOn: '2025-02-10', description: 'ETF contribution',
    }).expect(201);
    const valPreview = (await call(
      adultA,
      'get',
      `/accounts/${etf.id}/balance-preview?date=2025-02-20&bankBalance=560.00`,
    ).expect(200)).body;
    await call(adultA, 'post', `/accounts/${etf.id}/reconcile`).send({
      date: '2025-02-20', bankBalance: '560.00', expectedBalance: valPreview.ledgerBalance, kind: 'VALUATION',
    }).expect(201);

    // Mar 2025: mortgage split payment (€450 principal + €200 interest) and €40 credit card purchase
    await call(adultA, 'post', `/accounts/${loan.id}/loan-payments`).send({
      fromAccountId: checking.id, occurredOn: '2025-03-15',
      principalAmount: '450.00', interestAmount: '200.00', description: 'March mortgage',
    }).expect(201);
    await call(adultA, 'post', '/transactions/expense').send({
      accountId: cc.id, currency: 'EUR', amount: '40.00', occurredOn: '2025-03-18', description: 'Dinner',
    }).expect(201);

    // Apr 2025: credit card statement repayment (€40 Checking -> Visa, net worth unchanged)
    await call(adultA, 'post', '/transactions/transfer').send({
      accountId: checking.id, toAccountId: cc.id, currency: 'EUR',
      amount: '40.00', occurredOn: '2025-04-05', description: 'Pay Visa',
    }).expect(201);

    const res = await call(
      adultA,
      'get',
      `/reports/net-worth?from=2025-01&to=2025-04&personId=${personA}`,
    ).expect(200);

    expect(res.body.period).toEqual({ from: '2025-01', to: '2025-04' });
    expect(res.body.series).toEqual([
      {
        month: '2025-01',
        date: '2025-01-31',
        netWorthEur: '-7500.00',
        assetsEur: '2500.00',
        liabilitiesEur: '10000.00',
        liquidEur: '2500.00',
        investmentsEur: '0.00',
        creditCardsEur: '0.00',
        loansEur: '-10000.00',
        unrealizedGainEur: '0.00',
        missingCurrencies: [],
      },
      {
        month: '2025-02',
        date: '2025-02-28',
        netWorthEur: '-7440.00',
        assetsEur: '2560.00',
        liabilitiesEur: '10000.00',
        liquidEur: '2000.00',
        investmentsEur: '560.00',
        creditCardsEur: '0.00',
        loansEur: '-10000.00',
        unrealizedGainEur: '60.00',
        missingCurrencies: [],
      },
      {
        month: '2025-03',
        date: '2025-03-31',
        netWorthEur: '-7680.00',
        assetsEur: '1910.00',
        liabilitiesEur: '9590.00',
        liquidEur: '1350.00',
        investmentsEur: '560.00',
        creditCardsEur: '-40.00',
        loansEur: '-9550.00',
        unrealizedGainEur: '60.00',
        missingCurrencies: [],
      },
      {
        month: '2025-04',
        date: '2025-04-30',
        netWorthEur: '-7680.00',
        assetsEur: '1870.00',
        liabilitiesEur: '9550.00',
        liquidEur: '1310.00',
        investmentsEur: '560.00',
        creditCardsEur: '0.00',
        loansEur: '-9550.00',
        unrealizedGainEur: '60.00',
        missingCurrencies: [],
      },
    ]);

    expect(res.body.current).toMatchObject({
      netWorthEur: '-7680.00',
      assetsEur: '1870.00',
      liabilitiesEur: '9550.00',
      liquidEur: '1310.00',
      investmentsEur: '560.00',
      creditCardsEur: '0.00',
      loansEur: '-9550.00',
      unrealizedGainEur: '60.00',
      missingCurrencies: [],
    });
    expect(res.body.current.accounts).toHaveLength(6);
    expect(res.body.current.accounts.find((a: { id: string }) => a.id === etf.id)).toMatchObject({
      balance: '560.00',
      balanceEur: '560.00',
      investedAmount: '500.00',
      unrealizedGain: '60.00',
    });
    expect(res.body.current.accounts.find((a: { id: string }) => a.id === loan.id)).toMatchObject({
      balance: '-9550.00',
      balanceEur: '-9550.00',
      loan: expect.objectContaining({ lenderName: 'SLSP', originalPrincipal: '10000.00' }),
    });
    expect(cash.id).toBeTruthy();
    expect(savings.id).toBeTruthy();

    // 2. Dashboard summary includes matching assetsEur / liabilitiesEur for an account filter
    const dashLoan = await call(adultA, 'get', `/dashboard/summary?accountId=${loan.id}`).expect(200);
    expect(dashLoan.body.summary).toMatchObject({
      balanceEur: '-9550.00',
      assetsEur: '0.00',
      liabilitiesEur: '9550.00',
    });

    // 3. Foreign-currency conversion & missingCurrencies handling (using isolated HUF in 2020)
    await db.exchangeRate.deleteMany({
      where: { currency: 'HUF', rateDate: { lte: new Date('2020-04-30T00:00:00Z') }, source: 'ECB' },
    });
    await db.exchangeRate.create({
      data: { currency: 'HUF', rateDate: new Date('2020-02-15T00:00:00Z'), rate: '400.000000', source: 'ECB' },
    });
    await call(adultA, 'post', '/accounts').send({
      name: 'HUF Investment', type: 'INVESTMENT', currency: 'HUF', openingBalance: '400000.00', openingDate: '2020-01-01',
      ownerPersonIds: [fxPerson], othersAccess: 'READ',
    }).expect(201);

    const fxRes = await call(adultA, 'get', `/reports/net-worth?from=2020-01&to=2020-02&personId=${fxPerson}`).expect(200);
    expect(fxRes.body.series[0]).toMatchObject({
      month: '2020-01',
      netWorthEur: null,
      assetsEur: null,
      missingCurrencies: ['HUF'],
    });
    expect(fxRes.body.series[1]).toMatchObject({
      month: '2020-02',
      netWorthEur: '1000.00',
      assetsEur: '1000.00',
      investmentsEur: '1000.00',
      missingCurrencies: [],
    });

    // 4. Privacy enforcement: private (NONE) and SEE-only accounts owned by personB are invisible to adultA
    await call(adultB, 'post', '/accounts').send({
      name: 'Secret ETF', type: 'INVESTMENT', currency: 'EUR', openingBalance: '9000.00', openingDate: '2025-01-01',
      ownerPersonIds: [personB], othersAccess: 'NONE',
    }).expect(201);
    await call(adultB, 'post', '/accounts').send({
      name: 'See-Only Loan', type: 'LOAN', currency: 'EUR', openingBalance: '-5000.00', openingDate: '2025-01-01',
      ownerPersonIds: [personB], othersAccess: 'SEE',
    }).expect(201);

    const adultAViewOfB = await call(adultA, 'get', `/reports/net-worth?from=2025-01&to=2025-02&personId=${personB}`).expect(200);
    expect(adultAViewOfB.body.current.accounts).toEqual([]);
    expect(adultAViewOfB.body.current.netWorthEur).toBe('0.00');

    const adultBViewOfB = await call(adultB, 'get', `/reports/net-worth?from=2025-01&to=2025-02&personId=${personB}`).expect(200);
    expect(adultBViewOfB.body.current.accounts).toHaveLength(2);
    expect(adultBViewOfB.body.current).toMatchObject({
      assetsEur: '9000.00',
      liabilitiesEur: '5000.00',
      netWorthEur: '4000.00',
    });

    // 5. Rejects invalid month range
    await call(adultA, 'get', '/reports/net-worth?from=2025-06&to=2025-02').expect(400);
  });
});
