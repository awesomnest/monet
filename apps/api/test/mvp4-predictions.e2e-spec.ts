import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { bratislavaToday, shiftMonth } from '../src/reporting/reporting.dto.js';
import { configureApp } from '../src/setup.js';

describe('MVP4 Slice 3: Spending Predictions (#165)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let personA: string;

  const call = (actor: string, method: 'get' | 'post', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const uA = await db.user.create({
      data: { email: `pred-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Pred A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `pred-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Pred B' } } },
      include: { person: true },
    });
    personA = uA.person!.id;
    adultA = 'Bearer ' + await jwt.signAsync({ sub: uA.id, role: 'ADMIN' });
    adultB = 'Bearer ' + await jwt.signAsync({ sub: uB.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('detects recurring expenses, flags over-budget category, projects forward cash flow, and enforces privacy', async () => {
    const run = randomUUID().slice(0, 8);
    const today = bratislavaToday();
    const currentMonth = today.slice(0, 7);
    const openDate = `${shiftMonth(currentMonth, -5)}-01`;

    const accA = (await call(adultA, 'post', '/accounts').send({
      name: `Pred Bank ${run}`, type: 'BANK', currency: 'EUR', openingBalance: '5000.00', openingDate: openDate,
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;

    const cat = (await call(adultA, 'post', '/categories').send({
      nameEn: `Pred Housing ${run}`, nameSk: `Pred Bývanie ${run}`,
    }).expect(201)).body;

    // Set a tight budget (€500) on that category for the current month
    await call(adultA, 'post', '/budgets').send({
      month: currentMonth, categoryId: cat.id, limitEur: '500.00',
    }).expect(201);

    // Seed 4 completed trailing months of recurring rent (€800) + salary (€2400)
    for (const offset of [-4, -3, -2, -1]) {
      const ym = shiftMonth(currentMonth, offset);
      await call(adultA, 'post', '/transactions/income').send({
        accountId: accA.id, currency: 'EUR', amount: '2400.00', occurredOn: `${ym}-10`, description: `Salary ${run}`,
      }).expect(201);
      await call(adultA, 'post', '/transactions/expense').send({
        accountId: accA.id, currency: 'EUR', amount: '800.00', occurredOn: `${ym}-02`,
        categoryId: cat.id, description: `Rent ${run}`,
      }).expect(201);
    }

    const resA = await call(adultA, 'get', `/reports/predictions?months=4&accountId=${accA.id}`).expect(200);
    expect(resA.body.forecast).toHaveLength(4);
    expect(resA.body.methodology.trailingMonthsUsed).toBe(4);
    expect(resA.body.methodology.detectedRecurringCount).toBe(1);
    expect(resA.body.recurring[0]).toMatchObject({
      label: `Rent ${run}`,
      source: 'DETECTED',
      expectedAmountEur: '800.00',
      paidThisMonth: false,
    });
    expect(resA.body.currentMonth.upcomingRecurringEur).toBe('800.00');
    expect(resA.body.currentMonth.projectedIncomeEur).toBe('2400.00');

    const watched = resA.body.budgetWatch.find((b: { categoryId: string }) => b.categoryId === cat.id);
    expect(watched).toMatchObject({
      limitEur: '500.00',
      projectedMonthEndEur: '800.00',
      status: 'OVER_BUDGET',
    });

    // Privacy: adultB querying adultA's private accountId sees zero data
    const resB = await call(adultB, 'get', `/reports/predictions?months=3&accountId=${accA.id}`).expect(200);
    expect(resB.body.recurring).toEqual([]);
    expect(resB.body.currentMonth.projectedExpenseEur).toBe('0.00');
  });
});
