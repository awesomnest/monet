import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { bratislavaToday, shiftMonth } from '../src/reporting/reporting.dto.js';
import { configureApp } from '../src/setup.js';

describe('MVP4 Slice 4: Advanced Analytics (#166, #162)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let userAId: string;
  let personA: string;

  const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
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
      data: { email: `an-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Analytics A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `an-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Analytics B' } } },
      include: { person: true },
    });
    userAId = uA.id;
    personA = uA.person!.id;
    adultA = 'Bearer ' + await jwt.signAsync({ sub: uA.id, role: 'ADMIN' });
    adultB = 'Bearer ' + await jwt.signAsync({ sub: uB.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('computes savings rate, emergency runway, cross-shop basket, YoY volume-vs-price, and enforces privacy', async () => {
    const run = randomUUID().slice(0, 8);
    const today = bratislavaToday();
    const currentMonth = today.slice(0, 7);
    const priorMonth = shiftMonth(currentMonth, -13); // inside prior 3m YoY window [-14..-12]
    const recentMonth = shiftMonth(currentMonth, -1); // inside current 3m YoY window [-2..0] AND completed month!
    const openDate = `${shiftMonth(currentMonth, -16)}-01`;

    // Private liquid account for adultA: opening 7500 + 3 * (2000 - 1500) = 9000.00 EUR!
    const accA = (await call(adultA, 'post', '/accounts').send({
      name: `Analytics Bank ${run}`, type: 'BANK', currency: 'EUR', openingBalance: '7500.00', openingDate: openDate,
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;

    // 3 completed months: €2000 income, €1500 expense -> 25.0% savings rate, €1500 avg expense, 9000 / 1500 = 6.0m runway!
    for (const offset of [-3, -2, -1]) {
      const ym = shiftMonth(currentMonth, offset);
      await call(adultA, 'post', '/transactions/income').send({
        accountId: accA.id, currency: 'EUR', amount: '2000.00', occurredOn: `${ym}-05`, description: `Income ${run}`,
      }).expect(201);
      await call(adultA, 'post', '/transactions/expense').send({
        accountId: accA.id, currency: 'EUR', amount: '1500.00', occurredOn: `${ym}-10`, description: `Expense ${run}`,
      }).expect(201);
    }

    // Cross-shop basket & YoY volume-vs-price receipts owned by accA
    const lidl = await db.merchant.create({ data: { name: `An Lidl ${run}`, ico: `71${run.slice(0, 6)}` } });
    const tesco = await db.merchant.create({ data: { name: `An Tesco ${run}`, ico: `72${run.slice(0, 6)}` } });
    const milk = await db.product.create({ data: { name: `An Milk ${run}`, defaultUnit: 'L' } });
    const bread = await db.product.create({ data: { name: `An Bread ${run}`, defaultUnit: 'PIECE' } });

    // Prior YoY period: Milk 10L @ €1.00 = €10.00
    await db.receipt.create({
      data: {
        uid: uid(), status: 'PROCESSED', merchantId: lidl.id, accountId: accA.id, importedBy: userAId,
        occurredOn: new Date(`${priorMonth}-10T00:00:00Z`), issuedAt: new Date(`${priorMonth}-10T10:00:00Z`),
        totalAmount: '10.00',
        items: {
          create: [
            { position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM', quantity: '10.000', totalPrice: '10.00', productId: milk.id },
          ],
        },
      },
    });

    // Recent period at Lidl: Milk 12L @ €1.25 = €15.00, Bread 1pc @ €2.00
    await db.receipt.create({
      data: {
        uid: uid(), status: 'PROCESSED', merchantId: lidl.id, accountId: accA.id, importedBy: userAId,
        occurredOn: new Date(`${recentMonth}-12T00:00:00Z`), issuedAt: new Date(`${recentMonth}-12T10:00:00Z`),
        totalAmount: '17.00',
        items: {
          create: [
            { position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM', quantity: '12.000', totalPrice: '15.00', productId: milk.id },
            { position: 2, rawName: 'Bread', itemType: 'K', kind: 'ITEM', quantity: '1.000', totalPrice: '2.00', productId: bread.id },
          ],
        },
      },
    });

    // Recent period at Tesco: Milk 1L @ €1.50, Bread 1pc @ €2.50 -> shared 2-item basket Lidl €3.25 vs Tesco €4.00 (save €0.75)
    await db.receipt.create({
      data: {
        uid: uid(), status: 'PROCESSED', merchantId: tesco.id, accountId: accA.id, importedBy: userAId,
        occurredOn: new Date(`${recentMonth}-14T00:00:00Z`), issuedAt: new Date(`${recentMonth}-14T10:00:00Z`),
        totalAmount: '4.00',
        items: {
          create: [
            { position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM', quantity: '1.000', totalPrice: '1.50', productId: milk.id },
            { position: 2, rawName: 'Bread', itemType: 'K', kind: 'ITEM', quantity: '1.000', totalPrice: '2.50', productId: bread.id },
          ],
        },
      },
    });

    const resA = await call(adultA, 'get', `/reports/analytics?months=6&basketDays=180&personId=${personA}`).expect(200);
    expect(resA.body.financialHealth).toMatchObject({
      averageSavingsRatePct: '25.0',
      liquidAssetsEur: '9000.00',
      avgMonthlyExpenseEur: '1500.00',
      emergencyRunwayMonths: '6.0',
      missingCurrencies: [],
    });

    expect(resA.body.shopBasket).toMatchObject({
      sharedItemCount: 2,
      cheapestMerchantId: lidl.id,
      maxSavingsEur: '0.75',
    });
    expect(resA.body.shopBasket.shops[0]).toMatchObject({ merchantId: lidl.id, basketTotalEur: '3.25', deltaVsCheapestEur: '0.00' });
    expect(resA.body.shopBasket.shops[1]).toMatchObject({ merchantId: tesco.id, basketTotalEur: '4.00', deltaVsCheapestEur: '0.75' });

    // Milk YoY: prior 10L @ 1.00 (€10.00), current 13L total (€15.00 + €1.50 = €16.50) -> spendDelta = +6.50 = price + volume
    const milkRow = resA.body.yoy.volumeVsPrice.products.find((p: { productId: string }) => p.productId === milk.id);
    expect(milkRow).toBeDefined();
    expect(milkRow.spendDeltaEur).toBe('6.50');
    expect(Number(milkRow.priceEffectEur) + Number(milkRow.volumeEffectEur)).toBeCloseTo(6.5, 2);

    // Privacy: adultB querying personA sees empty analytics
    const resB = await call(adultB, 'get', `/reports/analytics?months=6&basketDays=180&personId=${personA}`).expect(200);
    expect(resB.body.financialHealth.liquidAssetsEur).toBe('0.00');
    expect(resB.body.shopBasket.sharedItemCount).toBe(0);
    expect(resB.body.yoy.volumeVsPrice.products).toEqual([]);
  });
});
