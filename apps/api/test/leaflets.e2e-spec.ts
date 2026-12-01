import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { LeafletsService } from '../src/leaflets/leaflets.service.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';

describe('Supermarket Leaflets ("Letáky") & Optimizer Integration (v0.4.0 Slice 4)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adminToken: string;
  let adultToken: string;
  let childToken: string;
  let userAId: string;
  let personA: string;

  const call = (token: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method](API + path).set('Authorization', token);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const uA = await db.user.create({
      data: { email: `leaf-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Leaf A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `leaf-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Leaf B' } } },
      include: { person: true },
    });
    const uC = await db.user.create({
      data: { email: `leaf-c-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Leaf C' } } },
      include: { person: true },
    });
    userAId = uA.id;
    personA = uA.person!.id;
    adminToken = 'Bearer ' + (await jwt.signAsync({ sub: uA.id, role: 'ADMIN' }));
    adultToken = 'Bearer ' + (await jwt.signAsync({ sub: uB.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: uC.id, role: 'CHILD' }));
  });

  afterAll(async () => app?.close());

  it('supports manual/batch offers, idempotent JSON feed sync, shopping-list & MIN_PRICE matching, optimizer leaflet preference, and RBAC', async () => {
    const run = randomUUID().slice(0, 8);
    const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

    // CHILD cannot view or manage leaflets (contains prices!)
    await call(childToken, 'get', '/leaflets/offers').expect(403);
    // ADULT cannot trigger admin feed sync
    await call(adultToken, 'post', '/leaflets/sync').send({ feedUrl: 'https://example.invalid/f.json' }).expect(403);

    const account = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Leaf Acc ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '500.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [personA],
          othersAccess: 'READ',
        })
        .expect(201)
    ).body;

    const category = await db.category.create({
      data: { nameEn: `Leaf Cat ${run}`, nameSk: `Leták Cat ${run}` },
    });
    const butter = await db.product.create({
      data: { name: `Maslo Leaf ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });
    const coffee = await db.product.create({
      data: { name: `Kava Leaf ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });

    const lidl = await db.merchant.create({ data: { name: `Lidl Leaf ${run}`, ico: `61${run.slice(0, 6)}` } });
    const tesco = await db.merchant.create({ data: { name: `Tesco Leaf ${run}`, ico: `62${run.slice(0, 6)}` } });

    // Seed historical receipt at Lidl: Butter 12.00/kg, Coffee 16.00/kg
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: lidl.id,
        accountId: account.id,
        occurredOn: new Date('2026-04-01T00:00:00Z'),
        totalAmount: '19.00',
        currency: 'EUR',
        importedBy: userAId,
        items: {
          create: [
            {
              position: 1,
              rawName: 'Maslo 250g',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '3.00',
              productId: butter.id,
              normalizedUnit: 'KG',
              normalizedUnitPrice: '12.0000',
            },
            {
              position: 2,
              rawName: 'Kava 1kg',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '16.00',
              productId: coffee.id,
              normalizedUnit: 'KG',
              normalizedUnitPrice: '16.0000',
            },
          ],
        },
      },
    });

    // Create a MIN_PRICE alert rule for Butter <= 9.00 EUR/kg
    await call(adminToken, 'post', '/price-alerts/rules')
      .send({ kind: 'MIN_PRICE', productId: butter.id, unit: 'KG', targetUnitPrice: '9.0000' })
      .expect(201);

    // Create an active shopping list with 1kg Butter + 1kg Coffee
    const list = (
      await call(adminToken, 'post', '/shopping-lists')
        .send({ name: `Týždenný nákup ${run}` })
        .expect(201)
    ).body;
    await call(adminToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ productId: butter.id, quantity: '1', unit: 'KG' })
      .expect(201);
    await call(adminToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ productId: coffee.id, quantity: '1', unit: 'KG' })
      .expect(201);

    // 1. Add manual active promotional offer at Tesco: Butter 250g @ 2.00 EUR (= 8.00 EUR/kg, beats 9.00 MIN_PRICE!)
    const manualOffer = (
      await call(adminToken, 'post', '/leaflets/offers')
        .send({
          merchantId: tesco.id,
          productId: butter.id,
          rawTitle: 'Maslo 250g Clubcard',
          promoPrice: '2.00',
          regularPrice: '3.49',
          sizeAmount: '0.250',
          sizeUnit: 'KG',
          loyaltyProgram: 'Clubcard',
          validFrom: '2026-04-10',
          validTo: '2026-04-16',
        })
        .expect(201)
    ).body;
    expect(manualOffer.normalizedUnit).toBe('KG');
    expect(manualOffer.normalizedUnitPrice).toBe('8.0000');

    // Add an EXPIRED Tesco offer for Coffee (must be ignored by optimizer on 2026-04-12!)
    await call(adminToken, 'post', '/leaflets/offers')
      .send({
        merchantId: tesco.id,
        productId: coffee.id,
        rawTitle: 'Kava 1kg expired',
        promoPrice: '5.00',
        sizeAmount: '1.000',
        sizeUnit: 'KG',
        validFrom: '2026-03-01',
        validTo: '2026-03-07',
      })
      .expect(201);

    // 2. Sync JSON feed (idempotent!) adding Tesco active Coffee 1kg @ 10.50 EUR
    const leafletsService = app.get(LeafletsService);
    const origFetch = leafletsService.fetchFn;
    leafletsService.fetchFn = async () =>
      Response.json({
        offers: [
          {
            merchantName: tesco.name,
            rawTitle: coffee.name,
            promoPrice: '10.50',
            regularPrice: '15.99',
            sizeAmount: '1',
            sizeUnit: 'KG',
            loyaltyProgram: 'Clubcard',
            validFrom: '2026-04-10',
            validTo: '2026-04-16',
            externalKey: `tesco-coffee-${run}`,
          },
        ],
      });
    try {
      const sync1 = (
        await call(adminToken, 'post', '/leaflets/sync')
          .send({ feedUrl: 'https://feed.example.invalid/sk.json' })
          .expect(201)
      ).body;
      expect(sync1).toMatchObject({ total: 1, created: 1, updated: 0 });

      const sync2 = (
        await call(adminToken, 'post', '/leaflets/sync')
          .send({ feedUrl: 'https://feed.example.invalid/sk.json' })
          .expect(201)
      ).body;
      expect(sync2).toMatchObject({ total: 1, created: 0, updated: 1 });
    } finally {
      leafletsService.fetchFn = origFetch;
    }

    // 3. List active offers matching active shopping lists: both Butter (hitsMinPriceAlert=true!) and Coffee match
    const matching = (
      await call(adminToken, 'get', '/leaflets/offers?asOf=2026-04-12&matchingLists=true').expect(200)
    ).body;
    const butterMatch = matching.items.find((o: { id: string }) => o.id === manualOffer.id);
    expect(butterMatch).toMatchObject({
      hitsMinPriceAlert: true,
      loyaltyProgram: 'Clubcard',
    });
    expect(butterMatch.matchingListNames).toContain(`Týždenný nákup ${run}`);

    // 4. Cheapest-Shop Optimizer combines active leaflets + receipts:
    // Tesco active leaflet total = 8.00 (Butter) + 10.50 (Coffee) = 18.50 (2 promos!), beating Lidl receipt total 28.00!
    const opt = (
      await call(adminToken, 'get', `/shopping-lists/${list.id}/optimize?asOf=2026-04-12`).expect(200)
    ).body;
    expect(opt.singleShopRanking[0]).toMatchObject({
      merchantId: tesco.id,
      coveredCount: 2,
      estimatedTotalEur: '18.50',
      promoCount: 2,
    });
    expect(opt.singleShopRanking[1]).toMatchObject({
      merchantId: lidl.id,
      coveredCount: 2,
      estimatedTotalEur: '28.00',
      promoCount: 0,
    });

    // 5. Update and delete offer
    const updated = (
      await call(adminToken, 'put', `/leaflets/offers/${manualOffer.id}`)
        .send({ promoPrice: '2.10' })
        .expect(200)
    ).body;
    expect(updated.promoPrice).toBe('2.10');
    expect(updated.normalizedUnitPrice).toBe('8.4000');

    await call(adminToken, 'delete', `/leaflets/offers/${manualOffer.id}`).expect(204);
  });
});
