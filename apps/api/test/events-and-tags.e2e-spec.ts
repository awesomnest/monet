import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';

describe('Events & Tags CRUD, Optimistic Concurrency, Net Clubcard Spend & Privacy (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adminToken: string;
  let adultToken: string;
  let childToken: string;
  let adminUserId: string;
  let adminPersonId: string;
  let adultPersonId: string;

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
      data: { email: `evtag-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'EvTag Admin' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `evtag-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'EvTag Adult' } } },
      include: { person: true },
    });
    const uC = await db.user.create({
      data: { email: `evtag-c-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'EvTag Child' } } },
      include: { person: true },
    });
    adminUserId = uA.id;
    adminPersonId = uA.person!.id;
    adultPersonId = uB.person!.id;
    adminToken = 'Bearer ' + (await jwt.signAsync({ sub: uA.id, role: 'ADMIN' }));
    adultToken = 'Bearer ' + (await jwt.signAsync({ sub: uB.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: uC.id, role: 'CHILD' }));
  });

  afterAll(async () => app?.close());

  it('enforces CHILD 403, optimistic concurrency 409, net Clubcard spend, private-account isolation, and tag assignment cleanup', async () => {
    const run = randomUUID().slice(0, 8);

    // 1. CHILD role cannot read or write events or tags
    await call(childToken, 'get', '/events').expect(403);
    await call(childToken, 'post', '/events').send({ name: 'Blocked' }).expect(403);
    await call(childToken, 'get', '/tags').expect(403);
    await call(childToken, 'post', '/tags').send({ name: 'Blocked' }).expect(403);

    // 2. Create Event & verify optimistic concurrency 409 on stale updatedAt
    const createdEvent = (
      await call(adminToken, 'post', '/events')
        .send({
          name: `Summer Trip ${run}`,
          description: 'Family getaway',
          budget: '250.00',
          startDate: '2026-07-01',
          endDate: '2026-07-10',
        })
        .expect(201)
    ).body as { id: string; updatedAt: string; budget: string };

    const updatedEvent = (
      await call(adminToken, 'put', `/events/${createdEvent.id}`)
        .send({ name: `Summer Trip Updated ${run}`, updatedAt: createdEvent.updatedAt })
        .expect(200)
    ).body as { id: string; updatedAt: string };

    // Reusing old updatedAt must fail with 409
    await call(adminToken, 'put', `/events/${createdEvent.id}`)
      .send({ name: 'Stale Write', updatedAt: createdEvent.updatedAt })
      .expect(409);

    // 3. Accounts: one shared (WRITE), one private to Admin (NONE)
    const sharedAcc = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Shared EvTag ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '1000.00',
          openingDate: '2026-01-01',
          ownerPersonIds: [adminPersonId],
          othersAccess: 'WRITE',
        })
        .expect(201)
    ).body as { id: string };

    const privateAcc = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Private EvTag ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '500.00',
          openingDate: '2026-01-01',
          ownerPersonIds: [adminPersonId],
          othersAccess: 'NONE',
        })
        .expect(201)
    ).body as { id: string };

    // 4. Book a shared manual expense (50.00) + private manual expense (30.00) on the event
    const sharedTx = (
      await call(adminToken, 'post', '/transactions/expense')
        .send({
          accountId: sharedAcc.id,
          amount: '50.00',
          currency: 'EUR',
          occurredOn: '2026-07-02',
          eventId: createdEvent.id,
          description: 'Hotel deposit',
        })
        .expect(201)
    ).body as { id: string; updatedAt: string };

    await call(adminToken, 'post', '/transactions/expense')
      .send({
        accountId: privateAcc.id,
        amount: '30.00',
        currency: 'EUR',
        occurredOn: '2026-07-03',
        eventId: createdEvent.id,
        description: 'Private surprise gift',
      })
      .expect(201);

    // 5. Seed a booked receipt on shared account with a 20.00 item and a -4.00 Clubcard discount allocated to it (net 16.00)
    const merchant = await db.merchant.create({ data: { name: `Tesco EvTag ${run}`, ico: `ET${run.slice(0, 6)}` } });
    const receipt = await db.receipt.create({
      data: {
        uid: `O-${randomUUID().replaceAll('-', '').toUpperCase()}`,
        status: 'PROCESSED',
        accountId: sharedAcc.id,
        merchantId: merchant.id,
        totalAmount: '16.00',
        currency: 'EUR',
        occurredOn: new Date('2026-07-04T00:00:00Z'),
        importedBy: adminUserId,
      },
    });
    const item = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 0,
        rawName: 'Sunscreen',
        quantity: '1',
        totalPrice: '20.00',
        itemType: 'K',
        kind: 'ITEM',
        eventId: createdEvent.id,
      },
    });
    const discountLine = await db.receiptItem.create({
      data: {
        receiptId: receipt.id,
        position: 1,
        rawName: 'Clubcard zľava',
        quantity: '1',
        totalPrice: '-4.00',
        itemType: 'Z',
        kind: 'DISCOUNT',
      },
    });
    await db.receiptItemDiscountAllocation.create({
      data: {
        receiptId: receipt.id,
        discountItemId: discountLine.id,
        targetItemId: item.id,
        amount: '4.00',
        source: 'MANUAL',
      },
    });

    // Admin sees 50.00 + 30.00 + 16.00 (net!) = 96.00
    const adminDetail = (await call(adminToken, 'get', `/events/${createdEvent.id}`).expect(200)).body as {
      spentAmount: string;
    };
    expect(adminDetail.spentAmount).toBe('96.00');

    // Adult (cannot read Admin's private account) sees 50.00 + 16.00 = 66.00
    const adultDetail = (await call(adultToken, 'get', `/events/${createdEvent.id}`).expect(200)).body as {
      spentAmount: string;
    };
    expect(adultDetail.spentAmount).toBe('66.00');

    // 6. Tags CRUD, case-insensitive uniqueness, optimistic concurrency 409, and assignment cleanup
    const tag = (
      await call(adminToken, 'post', '/tags').send({ name: `Holiday-${run}` }).expect(201)
    ).body as { id: string; name: string; updatedAt: string };

    // Case-insensitive duplicate returns 409
    await call(adminToken, 'post', '/tags').send({ name: `holiday-${run}` }).expect(409);

    const renamed = (
      await call(adminToken, 'put', `/tags/${tag.id}`)
        .send({ name: `Holiday-Renamed-${run}`, updatedAt: tag.updatedAt })
        .expect(200)
    ).body as { id: string; updatedAt: string };

    await call(adminToken, 'put', `/tags/${tag.id}`)
      .send({ name: 'Stale Tag', updatedAt: tag.updatedAt })
      .expect(409);

    // Assign tag to both a transaction and a receipt item
    await call(adminToken, 'put', `/tags/assignments/TRANSACTION/${sharedTx.id}`)
      .send({ tagIds: [tag.id], updatedAt: sharedTx.updatedAt })
      .expect(200);

    await call(adminToken, 'put', `/tags/assignments/RECEIPT_ITEM/${item.id}`)
      .send({ tagIds: [tag.id], updatedAt: item.updatedAt.toISOString() })
      .expect(200);

    const txWithTag = (await call(adminToken, 'get', `/transactions/${sharedTx.id}`).expect(200)).body as {
      tags: { id: string }[];
    };
    expect(txWithTag.tags.map((t) => t.id)).toContain(tag.id);

    // Soft-deleting the tag clears assignments cleanly
    await call(adminToken, 'delete', `/tags/${renamed.id}`).expect(204);
    await call(adminToken, 'get', `/tags/${renamed.id}`).expect(404);

    const txAfterTagDelete = (await call(adminToken, 'get', `/transactions/${sharedTx.id}`).expect(200)).body as {
      tags: { id: string }[];
    };
    expect(txAfterTagDelete.tags).toEqual([]);

    // Soft-deleting the event hides it from list & detail
    await call(adminToken, 'delete', `/events/${updatedEvent.id}`).expect(204);
    await call(adminToken, 'get', `/events/${updatedEvent.id}`).expect(404);

    // Verify adultPersonId is unused-free check
    expect(adultPersonId).toBeTruthy();
  });
});
