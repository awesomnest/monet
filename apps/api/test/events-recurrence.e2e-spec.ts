import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/setup.js';
import { PrismaService } from '../src/prisma/prisma.module.js';

const API = '/api/v1';

describe('Recurring Events & Seasonal Planning (v0.4.0 Slice 2)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let childToken: string;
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
      data: { email: `ev-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Ev A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `ev-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Ev B' } } },
      include: { person: true },
    });
    const uC = await db.user.create({
      data: { email: `ev-c-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Ev C' } } },
      include: { person: true },
    });
    personA = uA.person!.id;
    personB = uB.person!.id;
    adultA = 'Bearer ' + (await jwt.signAsync({ sub: uA.id, role: 'ADMIN' }));
    adultB = 'Bearer ' + (await jwt.signAsync({ sub: uB.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: uC.id, role: 'CHILD' }));
  });

  afterAll(async () => app?.close());

  it('supports yearly fixed-date and Easter recurrences, lead-time upcoming detection, historical items with privacy, and next-occurrence generation', async () => {
    const run = randomUUID().slice(0, 8);
    const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

    // CHILD cannot access events endpoints
    await call(childToken, 'get', '/events/upcoming').expect(403);

    const tag = (await call(adultA, 'post', '/tags').send({ name: `Seasonal ${run}` }).expect(201)).body;

    // 1. Create yearly fixed-date Christmas event (45-day lead window)
    const christmas2025 = (
      await call(adultA, 'post', '/events')
        .send({
          name: `Vianoce ${run} 2025`,
          description: 'Christmas groceries & gifts',
          budget: '500.00',
          startDate: '2025-12-24',
          endDate: '2025-12-26',
          recurrence: 'YEARLY',
          dateRule: 'FIXED_DATE',
          leadDays: 45,
          tagIds: [tag.id],
        })
        .expect(201)
    ).body;
    expect(christmas2025.recurrence).toBe('YEARLY');
    expect(christmas2025.dateRule).toBe('FIXED_DATE');
    expect(christmas2025.recurrenceMonth).toBe(12);
    expect(christmas2025.recurrenceDay).toBe(24);
    expect(christmas2025.occurrenceYear).toBe(2025);
    expect(christmas2025.seriesId).toBeTruthy();

    // 2. Create yearly Easter (Veľká noc) event (21-day lead window)
    const easter2025 = (
      await call(adultA, 'post', '/events')
        .send({
          name: `Veľká noc ${run} 2025`,
          startDate: '2025-04-20',
          endDate: '2025-04-21',
          recurrence: 'YEARLY',
          dateRule: 'EASTER',
          easterOffsetDays: 0,
          leadDays: 21,
        })
        .expect(201)
    ).body;
    expect(easter2025.dateRule).toBe('EASTER');
    expect(easter2025.seriesId).toBeTruthy();

    // 3. Seed booked receipt items on Vianoce 2025 (one on A's private account, one on shared account)
    const accPrivate = (
      await call(adultA, 'post', '/accounts')
        .send({
          name: `Ev Private ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '1000.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [personA],
          othersAccess: 'NONE',
        })
        .expect(201)
    ).body;
    const accShared = (
      await call(adultA, 'post', '/accounts')
        .send({
          name: `Ev Shared ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '1000.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [personA, personB],
          othersAccess: 'READ',
        })
        .expect(201)
    ).body;

    const category = await db.category.create({
      data: { nameEn: `Holiday Food ${run}`, nameSk: `Sviatočné ${run}` },
    });
    const carp = await db.product.create({
      data: { name: `Kapor ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });
    const gift = await db.product.create({
      data: { name: `Tajný darček ${run}`, categoryId: category.id, defaultUnit: 'PIECE' },
    });
    const merchant = await db.merchant.create({ data: { name: `Tesco ${run}`, ico: `88${run.slice(0, 6)}` } });

    // Shared receipt with Carp + Clubcard discount allocation
    const sharedReceipt = await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: merchant.id,
        accountId: accShared.id,
        occurredOn: new Date('2025-12-20T00:00:00Z'),
        totalAmount: '12.00',
        currency: 'EUR',
        importedBy: personA ? (await db.user.findFirst({ where: { person: { id: personA } } }))!.id : undefined!,
        items: {
          create: [
            {
              position: 1,
              rawName: 'Kapor čerstvý 2kg',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '2.000',
              totalPrice: '14.00',
              productId: carp.id,
              normalizedUnit: 'KG',
              normalizedUnitPrice: '6.0000',
              eventId: christmas2025.id,
            },
            {
              position: 2,
              rawName: 'Clubcard zľava',
              itemType: 'Z',
              kind: 'DISCOUNT',
              quantity: '1.000',
              totalPrice: '-2.00',
            },
          ],
        },
      },
      include: { items: true },
    });
    const carpLine = sharedReceipt.items.find((i) => i.kind === 'ITEM')!;
    const discLine = sharedReceipt.items.find((i) => i.kind === 'DISCOUNT')!;
    await db.receiptItemDiscountAllocation.create({
      data: {
        receiptId: sharedReceipt.id,
        discountItemId: discLine.id,
        targetItemId: carpLine.id,
        amount: '2.00',
        source: 'MANUAL',
      },
    });

    // Private receipt with Secret Gift (only visible to adultA!)
    const adminUser = (await db.user.findFirst({ where: { person: { id: personA } } }))!;
    await db.receipt.create({
      data: {
        uid: uid(),
        status: 'PROCESSED',
        merchantId: merchant.id,
        accountId: accPrivate.id,
        occurredOn: new Date('2025-12-18T00:00:00Z'),
        totalAmount: '49.90',
        currency: 'EUR',
        importedBy: adminUser.id,
        items: {
          create: [
            {
              position: 1,
              rawName: 'Tajný darček',
              itemType: 'K',
              kind: 'ITEM',
              quantity: '1.000',
              totalPrice: '49.90',
              productId: gift.id,
              normalizedUnit: 'PIECE',
              normalizedUnitPrice: '49.9000',
              eventId: christmas2025.id,
            },
          ],
        },
      },
    });

    // 4. Upcoming check in mid-November 2026: Vianoce is in lead window (39d left), Easter is NOT!
    const novUpcoming = (await call(adultA, 'get', '/events/upcoming?asOf=2026-11-15').expect(200)).body;
    const xmasUpcoming = novUpcoming.items.find((i: { seriesId: string }) => i.seriesId === christmas2025.seriesId);
    expect(xmasUpcoming).toMatchObject({
      sourceEventId: christmas2025.id,
      existingEventId: null,
      targetDate: '2026-12-24',
      daysUntil: 39,
      isInLeadWindow: true,
      occurrenceYear: 2026,
      suggestedName: `Vianoce ${run} 2026`,
      historicalProductCount: 2,
    });
    expect(novUpcoming.items.find((i: { seriesId: string }) => i.seriesId === easter2025.seriesId)).toBeUndefined();

    // Adult B only sees 1 historical product (Carp on shared account, NOT private gift!)
    const novUpcomingB = (await call(adultB, 'get', '/events/upcoming?asOf=2026-11-15').expect(200)).body;
    expect(novUpcomingB.items.find((i: { seriesId: string }) => i.seriesId === christmas2025.seriesId).historicalProductCount).toBe(1);

    // Upcoming check on 2026-03-20: Easter 2026 (2026-04-05) IS in 21-day lead window (16d left)!
    const marUpcoming = (await call(adultA, 'get', '/events/upcoming?asOf=2026-03-20').expect(200)).body;
    expect(marUpcoming.items.find((i: { seriesId: string }) => i.seriesId === easter2025.seriesId)).toMatchObject({
      targetDate: '2026-04-05',
      daysUntil: 16,
      occurrenceYear: 2026,
      suggestedName: `Veľká noc ${run} 2026`,
    });

    // 5. Generate next occurrence for Vianoce 2026 (inherits seriesId, budget, tags, 2-day duration)
    const christmas2026 = (
      await call(adultA, 'post', `/events/${christmas2025.id}/next-occurrence`)
        .send({ asOf: '2026-11-15' })
        .expect(201)
    ).body;
    expect(christmas2026).toMatchObject({
      name: `Vianoce ${run} 2026`,
      budget: '500.00',
      startDate: '2026-12-24',
      endDate: '2026-12-26',
      seriesId: christmas2025.seriesId,
      occurrenceYear: 2026,
    });
    expect(christmas2026.tags.map((t: { id: string }) => t.id)).toContain(tag.id);

    // Duplicate generation for 2026 returns 409 Conflict
    await call(adultA, 'post', `/events/${christmas2025.id}/next-occurrence`)
      .send({ asOf: '2026-11-15' })
      .expect(409);

    // Upcoming now links directly to existingEventId = christmas2026.id
    const novAfterCreate = (await call(adultA, 'get', '/events/upcoming?asOf=2026-11-15').expect(200)).body;
    expect(novAfterCreate.items.find((i: { seriesId: string }) => i.seriesId === christmas2025.seriesId).existingEventId).toBe(
      christmas2026.id,
    );

    // 6. Historical items on Vianoce 2026 shows Carp (net 12.00 EUR after Clubcard!) + Gift for A, only Carp for B
    const histA = (await call(adultA, 'get', `/events/${christmas2026.id}/historical-items`).expect(200)).body;
    expect(histA.occurrenceCount).toBe(2);
    expect(histA.items).toHaveLength(2);
    const carpHist = histA.items.find((i: { productId: string }) => i.productId === carp.id);
    expect(carpHist).toMatchObject({
      productName: `Kapor ${run}`,
      lastTotalPrice: '12.00',
      lastNormalizedUnitPrice: '6.0000',
      lastMerchantName: `Tesco ${run}`,
      purchaseCount: 1,
    });

    const histB = (await call(adultB, 'get', `/events/${christmas2026.id}/historical-items`).expect(200)).body;
    expect(histB.items).toHaveLength(1);
    expect(histB.items[0].productId).toBe(carp.id);
  });
});
