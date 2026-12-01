import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('MVP4 Slice 1: Personal Inflation Index (#163)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let userAId: string;
  let userBId: string;
  let personA: string;
  let personB: string;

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
      data: { email: `inf-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Inf A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `inf-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Inf B' } } },
      include: { person: true },
    });
    userAId = uA.id;
    userBId = uB.id;
    personA = uA.person!.id;
    personB = uB.person!.id;
    adultA = 'Bearer ' + await jwt.signAsync({ sub: uA.id, role: 'ADMIN' });
    adultB = 'Bearer ' + await jwt.signAsync({ sub: uB.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('computes expenditure-weighted household inflation from mapped receipts and enforces account privacy', async () => {
    const run = randomUUID().slice(0, 8);
    const merchant = await db.merchant.create({ data: { name: `Inf Market ${run}`, ico: `99${run.slice(0, 6)}` } });
    const dairy = (await call(adultA, 'post', '/categories').send({ nameEn: `Dairy ${run}`, nameSk: `Mliečne ${run}` }).expect(201)).body;
    const pantry = (await call(adultA, 'post', '/categories').send({ nameEn: `Pantry ${run}`, nameSk: `Špajza ${run}` }).expect(201)).body;

    const milk = await db.product.create({
      data: { name: `Milk ${run}`, categoryId: dairy.id, defaultUnit: 'L' },
    });
    const salt = await db.product.create({
      data: { name: `Salt ${run}`, categoryId: pantry.id, defaultUnit: 'KG' },
    });

    const accA = (await call(adultA, 'post', '/accounts').send({
      name: `Inf Acc A ${run}`, type: 'BANK', currency: 'EUR', openingBalance: '500.00', openingDate: '2024-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;
    const accB = (await call(adultB, 'post', '/accounts').send({
      name: `Inf Acc B ${run}`, type: 'BANK', currency: 'EUR', openingBalance: '500.00', openingDate: '2024-01-01',
      ownerPersonIds: [personB], othersAccess: 'NONE',
    }).expect(201)).body;

    const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

    // Adult A base period (2024-02): Milk 80L @ 1.00 = 80.00, Salt 20kg @ 1.00 = 20.00
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: merchant.id,
        accountId: accA.id,
        importedBy: userAId,
        occurredOn: new Date('2024-02-10T00:00:00Z'),
        issuedAt: new Date('2024-02-10T10:00:00Z'),
        totalAmount: '100.00',
        items: {
          create: [
            {
              position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM',
              quantity: '80.000', totalPrice: '80.00', productId: milk.id,
            },
            {
              position: 2, rawName: 'Salt 1kg', itemType: 'K', kind: 'ITEM',
              quantity: '20.000', totalPrice: '20.00', productId: salt.id,
            },
          ],
        },
      },
    });

    // Adult A compare period (2025-02): Milk 80L @ 1.20 = 96.00 (via reviewedTotalPrice!), Salt 20kg @ 1.00 = 20.00
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: merchant.id,
        accountId: accA.id,
        importedBy: userAId,
        occurredOn: new Date('2025-02-12T00:00:00Z'),
        issuedAt: new Date('2025-02-12T10:00:00Z'),
        totalAmount: '116.00',
        items: {
          create: [
            {
              position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM',
              quantity: '80.000', totalPrice: '100.00', reviewedTotalPrice: '96.00', productId: milk.id,
            },
            {
              position: 2, rawName: 'Salt 1kg', itemType: 'K', kind: 'ITEM',
              quantity: '20.000', totalPrice: '20.00', productId: salt.id,
            },
          ],
        },
      },
    });

    // Adult B private receipt at the SAME merchant with wildly inflated milk (5.00/L) — must NOT leak to Adult A!
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: merchant.id,
        accountId: accB.id,
        importedBy: userBId,
        occurredOn: new Date('2025-02-15T00:00:00Z'),
        issuedAt: new Date('2025-02-15T10:00:00Z'),
        totalAmount: '500.00',
        items: {
          create: [
            {
              position: 1, rawName: 'Milk 1L', itemType: 'K', kind: 'ITEM',
              quantity: '100.000', totalPrice: '500.00', productId: milk.id,
            },
          ],
        },
      },
    });

    const resA = await call(
      adultA,
      'get',
      `/reports/inflation?preset=custom&baseFrom=2024-02&baseTo=2024-02&compareFrom=2025-02&compareTo=2025-02&merchantId=${merchant.id}`,
    ).expect(200);

    // 0.80 * 20% + 0.20 * 0% = +16.0% (index = 116.0), private receipt from B excluded!
    expect(resA.body.summary).toEqual({
      inflationPct: '16.0',
      indexValue: '116.0',
      matchedProductCount: 2,
      coveragePct: '100.0',
      baseBasketSpendEur: '100.00',
      compareBasketSpendEur: '116.00',
      totalMappedCompareSpendEur: '116.00',
    });
    expect(resA.body.topDrivers).toHaveLength(1);
    expect(resA.body.topDrivers[0]).toMatchObject({
      productId: milk.id,
      baseUnitPrice: '1.0000',
      compareUnitPrice: '1.2000',
      changePct: '20.0',
      weightPct: '80.0',
      weightedContributionPct: '16.00',
    });
    expect(resA.body.topDrops).toEqual([]);

    // Category filter narrows to Dairy only -> +20.0%
    const resDairy = await call(
      adultA,
      'get',
      `/reports/inflation?preset=custom&baseFrom=2024-02&baseTo=2024-02&compareFrom=2025-02&compareTo=2025-02&merchantId=${merchant.id}&categoryId=${dairy.id}`,
    ).expect(200);
    expect(resDairy.body.summary.inflationPct).toBe('20.0');
    expect(resDairy.body.summary.matchedProductCount).toBe(1);

    // Adult B cannot see Adult A's base receipts -> no matched basket for B
    const resB = await call(
      adultB,
      'get',
      `/reports/inflation?preset=custom&baseFrom=2024-02&baseTo=2024-02&compareFrom=2025-02&compareTo=2025-02&merchantId=${merchant.id}`,
    ).expect(200);
    expect(resB.body.summary.inflationPct).toBeNull();
    expect(resB.body.summary.matchedProductCount).toBe(0);
  });
});
