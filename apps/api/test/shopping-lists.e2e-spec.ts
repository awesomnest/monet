import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';

describe('Smart Shopping Lists & Cheapest-Shop Optimizer (v0.4.0 Slice 3)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let childToken: string;
  let userAId: string;
  let personA: string;
  let personB: string;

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
      data: { email: `shop-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Shop A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `shop-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Shop B' } } },
      include: { person: true },
    });
    const uC = await db.user.create({
      data: { email: `shop-c-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Kid C' } } },
      include: { person: true },
    });
    userAId = uA.id;
    personA = uA.person!.id;
    personB = uB.person!.id;
    adultA = 'Bearer ' + (await jwt.signAsync({ sub: uA.id, role: 'ADMIN' }));
    adultB = 'Bearer ' + (await jwt.signAsync({ sub: uB.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: uC.id, role: 'CHILD' }));
  });

  afterAll(async () => app?.close());

  it('manages shared lists, enforces CHILD request mode without prices, optimizes shops with privacy, clones on recurring events, and auto-assigns Event on receipt capture', async () => {
    const run = randomUUID().slice(0, 8);
    const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

    const accShared = (
      await call(adultA, 'post', '/accounts')
        .send({
          name: `Shop Shared ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '500.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [personA, personB],
          othersAccess: 'READ',
        })
        .expect(201)
    ).body;
    const accPrivate = (
      await call(adultA, 'post', '/accounts')
        .send({
          name: `Shop Private ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '500.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [personA],
          othersAccess: 'NONE',
        })
        .expect(201)
    ).body;

    const category = await db.category.create({
      data: { nameEn: `Shop Cat ${run}`, nameSk: `Nákup Cat ${run}` },
    });
    const butter = await db.product.create({
      data: { name: `Maslo Shop ${run}`, categoryId: category.id, defaultUnit: 'PIECE' },
    });
    const coffee = await db.product.create({
      data: { name: `Kava Shop ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });

    const lidl = await db.merchant.create({ data: { name: `Lidl ${run}`, ico: `71${run.slice(0, 6)}` } });
    const tesco = await db.merchant.create({ data: { name: `Tesco ${run}`, ico: `72${run.slice(0, 6)}` } });

    // Seed historical net prices:
    // Shared account at Lidl: Butter 2.00/pc, Coffee 14.00/kg => for 2 Butter + 1 Coffee = 18.00
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: lidl.id,
        accountId: accShared.id,
        occurredOn: new Date('2026-04-01T00:00:00Z'),
        totalAmount: '18.00',
        currency: 'EUR',
        importedBy: userAId,
        items: {
          create: [
            {
              position: 1,
              rawName: 'Maslo',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '2.000',
              totalPrice: '4.00',
              productId: butter.id,
              normalizedUnit: 'PIECE',
              normalizedUnitPrice: '2.0000',
            },
            {
              position: 2,
              rawName: 'Kava 1kg',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '14.00',
              productId: coffee.id,
              normalizedUnit: 'KG',
              normalizedUnitPrice: '14.0000',
            },
          ],
        },
      },
    });

    // Private account (only adultA!) at Tesco: Butter 2.50/pc, Coffee 10.00/kg (after Clubcard!) => 15.00
    const tescoReceipt = await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: tesco.id,
        accountId: accPrivate.id,
        occurredOn: new Date('2026-04-02T00:00:00Z'),
        totalAmount: '12.50',
        currency: 'EUR',
        importedBy: userAId,
        items: {
          create: [
            {
              position: 1,
              rawName: 'Maslo',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '2.50',
              productId: butter.id,
              normalizedUnit: 'PIECE',
              normalizedUnitPrice: '2.5000',
            },
            {
              position: 2,
              rawName: 'Kava 1kg',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '13.00',
              productId: coffee.id,
              normalizedUnit: 'KG',
              normalizedUnitPrice: '10.0000',
            },
            {
              position: 3,
              rawName: 'Clubcard zľava',
              itemType: 'Z',
              kind: 'DISCOUNT',
              quantity: '1.000',
              totalPrice: '-3.00',
            },
          ],
        },
      },
      include: { items: true },
    });
    await db.receiptItemDiscountAllocation.create({
      data: {
        receiptId: tescoReceipt.id,
        discountItemId: tescoReceipt.items[2]!.id,
        targetItemId: tescoReceipt.items[1]!.id,
        amount: '3.00',
        source: 'MANUAL',
      },
    });

    // 1. Create recurring Event + linked ShoppingList
    const xmas2025 = (
      await call(adultA, 'post', '/events')
        .send({
          name: `Vianoce Shop ${run} 2025`,
          startDate: '2025-12-24',
          recurrence: 'YEARLY',
          dateRule: 'FIXED_DATE',
          leadDays: 45,
        })
        .expect(201)
    ).body;

    const list = (
      await call(adultA, 'post', '/shopping-lists')
        .send({ name: `Vianoce 2025 zoznam ${run}`, eventId: xmas2025.id })
        .expect(201)
    ).body;

    await call(adultA, 'post', `/shopping-lists/${list.id}/items`)
      .send({ productId: butter.id, quantity: '2', unit: 'PIECE' })
      .expect(201);
    await call(adultA, 'post', `/shopping-lists/${list.id}/items`)
      .send({ productId: coffee.id, quantity: '1', unit: 'KG' })
      .expect(201);

    // 2. CHILD can view active list & add a requested item, but CANNOT optimize or delete!
    const childLists = (await call(childToken, 'get', '/shopping-lists').expect(200)).body;
    expect(childLists.some((l: { id: string }) => l.id === list.id)).toBe(true);
    const childItem = (
      await call(childToken, 'post', `/shopping-lists/${list.id}/items`)
        .send({ customName: 'Čokoládový Mikuláš', quantity: '1' })
        .expect(201)
    ).body;
    expect(childItem.requestedByName).toBe('Kid C');
    await call(childToken, 'get', `/shopping-lists/${list.id}/optimize`).expect(403);
    await call(childToken, 'delete', `/shopping-lists/${list.id}`).expect(403);

    // 3. Optimize as adultA sees BOTH Tesco (15.00, cheapest!) and Lidl (18.00) + split plan (14.00 saving 1.00!)
    const optA = (await call(adultA, 'get', `/shopping-lists/${list.id}/optimize?asOf=2026-04-10`).expect(200)).body;
    expect(optA.singleShopRanking[0]).toMatchObject({
      merchantId: tesco.id,
      coveredCount: 2,
      estimatedTotalEur: '15.00',
    });
    expect(optA.bestSplitPlan).toMatchObject({
      estimatedTotalEur: '14.00',
      savingsVsBestSingleEur: '1.00',
    });

    // Optimize as adultB ONLY sees shared account (Lidl 18.00) — private Tesco receipt is hidden!
    const optB = (await call(adultB, 'get', `/shopping-lists/${list.id}/optimize?asOf=2026-04-10`).expect(200)).body;
    expect(optB.singleShopRanking).toHaveLength(1);
    expect(optB.singleShopRanking[0].merchantId).toBe(lidl.id);

    // 4. Recurring Event next-occurrence automatically clones the shopping list (reset to PENDING)!
    const xmas2026 = (
      await call(adultA, 'post', `/events/${xmas2025.id}/next-occurrence`)
        .send({ asOf: '2026-11-15' })
        .expect(201)
    ).body;
    expect(xmas2026.clonedShoppingListIds).toHaveLength(1);
    const clonedList = (await call(adultA, 'get', `/shopping-lists/${xmas2026.clonedShoppingListIds[0]}`).expect(200)).body;
    expect(clonedList.eventId).toBe(xmas2026.id);
    expect(clonedList.items).toHaveLength(3);
    expect(clonedList.items.every((i: { status: string }) => i.status === 'PENDING')).toBe(true);

    // 5. Receipt capture with shoppingListId auto-assigns matched items to the linked Event and marks them PURCHASED!
    // Map normalizedName "MASLO VIANOCNE" -> butter for Tesco
    await db.itemMapping.create({
      data: {
        merchantId: tesco.id,
        normalizedName: 'maslo vianocne',
        productId: butter.id,
        source: 'MANUAL',
        confirmedBy: userAId,
      },
    });
    const captureUid = uid();
    const ekasa = app.get(EkasaClient);
    const origFetch = ekasa.fetchFn;
    ekasa.fetchFn = async () =>
      Response.json({
        returnValue: 0,
        receipt: {
          receiptId: captureUid,
          ico: tesco.ico,
          organization: { ico: tesco.ico, name: tesco.name },
          issueDate: '15.12.2026 10:00:00',
          totalPrice: 4.58,
          items: [
            { name: 'Maslo vianocne', itemType: 'K', quantity: 2, price: 4.58 },
          ],
        },
      });
    try {
      const imported = (
        await call(adultA, 'post', '/receipts')
          .send({ qrPayload: captureUid, accountId: accShared.id, shoppingListId: clonedList.id })
          .expect(201)
      ).body;
      const receiptDetail = (await call(adultA, 'get', `/receipts/${imported.id}`).expect(200)).body;
      expect(receiptDetail.items[0].eventId).toBe(xmas2026.id);

      const updatedCloned = (await call(adultA, 'get', `/shopping-lists/${clonedList.id}`).expect(200)).body;
      const butterItem = updatedCloned.items.find((i: { productId: string | null }) => i.productId === butter.id);
      expect(butterItem.status).toBe('PURCHASED');
      expect(butterItem.purchasedReceiptItemId).toBe(receiptDetail.items[0].id);
    } finally {
      ekasa.fetchFn = origFetch;
    }
  });

  it('suggests adding a missed receipt item to a recurring event shopping list and clones it as PENDING next year', async () => {
    const run = randomUUID().slice(0, 8);
    const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

    const acc = (
      await call(adultA, 'post', '/accounts')
        .send({
          name: `Prompt Acc ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '300.00',
          openingDate: '2026-01-01',
          ownerPersonIds: [personA],
          othersAccess: 'WRITE',
        })
        .expect(201)
    ).body;

    const hera = await db.product.create({
      data: { name: `Hera 250g ${run}`, defaultUnit: 'PIECE' },
    });
    const merchant = await db.merchant.create({
      data: { name: `Billa Prompt ${run}`, ico: `BP${run.slice(0, 6)}` },
    });

    // Yearly recurring event Vianoce 2026 with a linked shopping list (Hera is NOT on it yet!)
    const vianoce2026 = (
      await call(adultA, 'post', '/events')
        .send({
          name: `Vianoce 2026 ${run}`,
          startDate: '2026-12-24',
          endDate: '2026-12-26',
          recurrence: 'YEARLY',
          dateRule: 'FIXED_DATE',
          recurrenceMonth: 12,
          recurrenceDay: 24,
          leadDays: 45,
        })
        .expect(201)
    ).body;

    const vianoceList = (
      await call(adultA, 'post', '/shopping-lists')
        .send({ name: `Vianoce 2026 nákup ${run}`, eventId: vianoce2026.id })
        .expect(201)
    ).body;

    // Seed a receipt containing Hera (bought impulsively, missed on the list)
    const receipt = await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        accountId: acc.id,
        merchantId: merchant.id,
        totalAmount: '1.89',
        currency: 'EUR',
        occurredOn: new Date('2026-12-10T00:00:00Z'),
        importedBy: userAId,
      },
    });
    const heraLine = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 0,
        rawName: 'HERA MASLOVA 250G',
        quantity: '2',
        totalPrice: '1.89',
        itemType: 'K',
        kind: 'ITEM',
        productId: hera.id,
      },
    });

    // 1. Assign Hera receipt item to Vianoce 2026 -> API returns shoppingListSuggestion!
    const assigned = (
      await call(adultA, 'put', `/receipt-items/${heraLine.id}`)
        .send({ eventId: vianoce2026.id, updatedAt: heraLine.updatedAt.toISOString() })
        .expect(200)
    ).body;

    expect(assigned.shoppingListSuggestion).toMatchObject({
      eventId: vianoce2026.id,
      eventName: vianoce2026.name,
      isRecurring: true,
      lists: [{ id: vianoceList.id, name: vianoceList.name, status: 'ACTIVE' }],
      suggestedItem: {
        productId: hera.id,
        customName: null,
        label: hera.name,
        quantity: '2',
        unit: 'PIECE',
        purchasedReceiptItemId: heraLine.id,
      },
    });

    // 2. User accepts popup -> adds Hera to Vianoce 2026 list as PURCHASED linked to receipt item
    const addedItem = (
      await call(adultA, 'post', `/shopping-lists/${vianoceList.id}/items`)
        .send({
          productId: hera.id,
          quantity: '2',
          unit: 'PIECE',
          status: 'PURCHASED',
          purchasedReceiptItemId: heraLine.id,
        })
        .expect(201)
    ).body;
    expect(addedItem.status).toBe('PURCHASED');
    expect(addedItem.purchasedReceiptItemId).toBe(heraLine.id);

    // 3. Another receipt item with the SAME product assigned to Vianoce 2026 does NOT nag again!
    const heraLine2 = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 1,
        rawName: 'HERA MASLOVA 250G',
        quantity: '1',
        totalPrice: '0.95',
        itemType: 'K',
        kind: 'ITEM',
        productId: hera.id,
      },
    });
    const assignedDup = (
      await call(adultA, 'put', `/receipt-items/${heraLine2.id}`)
        .send({ eventId: vianoce2026.id, updatedAt: heraLine2.updatedAt.toISOString() })
        .expect(200)
    ).body;
    expect(assignedDup.shoppingListSuggestion).toBeNull();

    // 4. Next year: Prepare next occurrence (Vianoce 2027) -> Hera is automatically cloned as PENDING!
    const vianoce2027 = (
      await call(adultA, 'post', `/events/${vianoce2026.id}/next-occurrence`)
        .send({ asOf: '2027-11-15' })
        .expect(201)
    ).body;
    expect(vianoce2027.clonedShoppingListIds).toHaveLength(1);
    const list2027 = (
      await call(adultA, 'get', `/shopping-lists/${vianoce2027.clonedShoppingListIds[0]}`).expect(200)
    ).body;
    expect(list2027.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          productId: hera.id,
          status: 'PENDING',
          quantity: '2',
        }),
      ]),
    );

    // 5. Recurring event with NO shopping list yet still returns suggestion with lists: []
    const easter = (
      await call(adultA, 'post', '/events')
        .send({
          name: `Velka noc 2026 ${run}`,
          startDate: '2026-04-05',
          recurrence: 'YEARLY',
          dateRule: 'EASTER',
          easterOffsetDays: 0,
        })
        .expect(201)
    ).body;
    const unmappedLine = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 2,
        rawName: 'VELKONOCNY BARANCEK',
        quantity: '1',
        totalPrice: '4.50',
        itemType: 'K',
        kind: 'ITEM',
      },
    });
    const easterAssigned = (
      await call(adultA, 'put', `/receipt-items/${unmappedLine.id}`)
        .send({ eventId: easter.id, updatedAt: unmappedLine.updatedAt.toISOString() })
        .expect(200)
    ).body;
    expect(easterAssigned.shoppingListSuggestion).toMatchObject({
      eventId: easter.id,
      isRecurring: true,
      lists: [],
      suggestedItem: {
        productId: null,
        customName: 'VELKONOCNY BARANCEK',
        label: 'VELKONOCNY BARANCEK',
        quantity: '1',
      },
    });

    // 6. Non-recurring event with NO shopping list returns null (no popup noise)
    const oneOff = (
      await call(adultA, 'post', '/events')
        .send({ name: `One-off repair ${run}`, startDate: '2026-05-01' })
        .expect(201)
    ).body;
    const oneOffLine = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 3,
        rawName: 'SKRUTKY',
        quantity: '1',
        totalPrice: '2.00',
        itemType: 'K',
        kind: 'ITEM',
      },
    });
    const oneOffAssigned = (
      await call(adultA, 'put', `/receipt-items/${oneOffLine.id}`)
        .send({ eventId: oneOff.id, updatedAt: oneOffLine.updatedAt.toISOString() })
        .expect(200)
    ).body;
    expect(oneOffAssigned.shoppingListSuggestion).toBeNull();
  });
});
