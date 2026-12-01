import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import {
  WebPushService,
  type PushPayload,
  type PushSendOutcome,
  type PushTarget,
} from '../src/notifications/web-push.service.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';

const makeBlankPng = () =>
  sharp({ create: { width: 300, height: 300, channels: 3, background: '#ffffff' } }).png().toBuffer();

interface RecordedPush {
  target: PushTarget;
  payload: PushPayload;
}

describe('Notifications & zero-permission At-the-shop sessions (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let notificationsService: NotificationsService;

  let adminToken: string;
  let adultToken: string;
  let childToken: string;
  let adminId: string;
  let adultId: string;
  let childId: string;
  let adminPersonId: string;
  let adultPersonId: string;

  const sentPushes: RecordedPush[] = [];
  let nextPushOutcome: PushSendOutcome = 'sent';

  const call = (token: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method](API + path).set('Authorization', token);

  beforeAll(async () => {
    const mockWebPush = {
      send: vi.fn<(target: PushTarget, payload: PushPayload) => Promise<PushSendOutcome>>(
        async (target, payload) => {
          sentPushes.push({ target, payload });
          return nextPushOutcome;
        },
      ),
    };

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WebPushService)
      .useValue(mockWebPush)
      .compile();

    app = module.createNestApplication();
    configureApp(app);
    await app.init();

    db = app.get(PrismaService);
    notificationsService = app.get(NotificationsService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const admin = await db.user.create({
      data: {
        email: `notif-admin-${run}@test.invalid`,
        passwordHash: 'fixture',
        role: 'ADMIN',
        locale: 'en',
        person: { create: { name: 'Admin Anna' } },
      },
      include: { person: true },
    });
    const adult = await db.user.create({
      data: {
        email: `notif-adult-${run}@test.invalid`,
        passwordHash: 'fixture',
        role: 'ADULT',
        locale: 'en',
        person: { create: { name: 'Adult Boris' } },
      },
      include: { person: true },
    });
    const child = await db.user.create({
      data: {
        email: `notif-child-${run}@test.invalid`,
        passwordHash: 'fixture',
        role: 'CHILD',
        locale: 'en',
        person: { create: { name: 'Kid Clara' } },
      },
      include: { person: true },
    });

    adminId = admin.id;
    adultId = adult.id;
    childId = child.id;
    adminPersonId = admin.person!.id;
    adultPersonId = adult.person!.id;

    adminToken = 'Bearer ' + (await jwt.signAsync({ sub: admin.id, role: 'ADMIN' }));
    adultToken = 'Bearer ' + (await jwt.signAsync({ sub: adult.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: child.id, role: 'CHILD' }));
  });

  beforeEach(() => {
    sentPushes.length = 0;
    nextPushOutcome = 'sent';
  });

  afterAll(async () => app?.close());

  it('serves a stable VAPID public key, validates preferences, enforces SSRF endpoint allowlist, and prunes gone subscriptions', async () => {
    const key1 = (await call(adminToken, 'get', '/notifications/vapid-public-key').expect(200)).body;
    const key2 = (await call(adultToken, 'get', '/notifications/vapid-public-key').expect(200)).body;
    expect(key1.publicKey).toBeTruthy();
    expect(key2.publicKey).toBe(key1.publicKey);

    // Default preferences: opted out and privacyMode on.
    const defaultPref = (await call(adminToken, 'get', '/notifications/preferences').expect(200)).body;
    expect(defaultPref.enabled).toBe(false);
    expect(defaultPref.privacyMode).toBe(true);

    // Half-filled quiet hours must be rejected.
    await call(adminToken, 'put', '/notifications/preferences')
      .send({ quietHoursStart: '22:00', quietHoursEnd: null })
      .expect(400);

    // Valid preferences update succeeds.
    const updatedPref = (
      await call(adminToken, 'put', '/notifications/preferences')
        .send({ enabled: true, privacyMode: true, quietHoursStart: null, quietHoursEnd: null })
        .expect(200)
    ).body;
    expect(updatedPref.enabled).toBe(true);

    // Reject LAN / non-allowlisted push endpoints (SSRF guard).
    await call(adminToken, 'post', '/notifications/subscriptions')
      .send({
        endpoint: 'https://192.168.1.50/push',
        keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' },
      })
      .expect(400);

    // Register a valid FCM endpoint; response exposes only endpointHost (never secrets).
    const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
    const registered = (
      await call(adminToken, 'post', '/notifications/subscriptions')
        .send({
          endpoint,
          keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' },
          deviceLabel: 'Pixel 9',
        })
        .expect(201)
    ).body;
    expect(registered.endpointHost).toBe('fcm.googleapis.com');
    expect(registered.deviceLabel).toBe('Pixel 9');
    expect(registered.p256dh).toBeUndefined();
    expect(registered.auth).toBeUndefined();

    const list = (await call(adminToken, 'get', '/notifications/subscriptions').expect(200)).body;
    expect(list.some((s: { id: string }) => s.id === registered.id)).toBe(true);

    // Test notification sends push and creates an in-app item.
    const testResult = (await call(adminToken, 'post', '/notifications/test').expect(200)).body;
    expect(testResult).toEqual({ sent: 1, failed: 0, removed: 0, totalSubscriptions: 1 });
    expect(sentPushes).toHaveLength(1);
    expect(sentPushes[0]?.payload.url).toBe('/settings/notifications');

    // CHILD test notification uses /notifications (not /settings/notifications).
    await call(childToken, 'post', '/notifications/test').expect(200);
    const childFeed = (await call(childToken, 'get', '/notifications').expect(200)).body;
    expect(childFeed.items[0].url).toBe('/notifications');

    // Gone (410) delivery automatically removes the stale subscription.
    nextPushOutcome = 'gone';
    const goneResult = (await call(adminToken, 'post', '/notifications/test').expect(200)).body;
    expect(goneResult).toEqual({ sent: 0, failed: 0, removed: 1, totalSubscriptions: 1 });
    const afterGone = (await call(adminToken, 'get', '/notifications/subscriptions').expect(200)).body;
    expect(afterGone).toHaveLength(0);

    // Unsubscribe by endpoint & delete by id lifecycle.
    const ep2 = `https://updates.push.services.mozilla.com/wpush/v2/${randomUUID()}`;
    await call(adminToken, 'post', '/notifications/subscriptions')
      .send({ endpoint: ep2, keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' } })
      .expect(201);
    const unsub = (
      await call(adminToken, 'post', '/notifications/subscriptions/unsubscribe')
        .send({ endpoint: ep2 })
        .expect(200)
    ).body;
    expect(unsub.removed).toBe(1);

    const ep3 = `https://web.push.apple.com/token-${randomUUID()}`;
    const sub3 = (
      await call(adminToken, 'post', '/notifications/subscriptions')
        .send({ endpoint: ep3, keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' } })
        .expect(201)
    ).body;
    await call(adminToken, 'delete', `/notifications/subscriptions/${sub3.id}`).expect(204);
  });

  it('triggers deduplicated 80%/100% budget alerts respecting AccountAccessService and privacy mode', async () => {
    const run = randomUUID().slice(0, 8);

    // Opt both ADMIN and ADULT in; ADMIN keeps privacyMode=true, ADULT sets privacyMode=false.
    await call(adminToken, 'put', '/notifications/preferences')
      .send({ enabled: true, privacyMode: true, quietHoursStart: null, quietHoursEnd: null })
      .expect(200);
    await call(adultToken, 'put', '/notifications/preferences')
      .send({ enabled: true, privacyMode: false, quietHoursStart: null, quietHoursEnd: null })
      .expect(200);

    // Register push subscriptions for both to verify privacyMode on push payloads.
    await call(adminToken, 'post', '/notifications/subscriptions')
      .send({
        endpoint: `https://fcm.googleapis.com/fcm/send/admin-${run}`,
        keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' },
      })
      .expect(201);
    await call(adultToken, 'post', '/notifications/subscriptions')
      .send({
        endpoint: `https://fcm.googleapis.com/fcm/send/adult-${run}`,
        keys: { p256dh: 'p256dh-sample-key-123456', auth: 'auth-sample-key-123456' },
      })
      .expect(201);

    // Private account visible ONLY to ADMIN (othersAccess: NONE).
    const privateAccount = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Private Budget Acc ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '1000.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [adminPersonId],
          othersAccess: 'NONE',
        })
        .expect(201)
    ).body;

    // Shared account visible to both ADMIN and ADULT.
    const sharedAccount = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Shared Budget Acc ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '1000.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [adminPersonId, adultPersonId],
          othersAccess: 'READ',
        })
        .expect(201)
    ).body;

    const privateCat = await db.category.create({
      data: { nameEn: `PrivateCat-${run}`, nameSk: `Sukromna-${run}` },
    });
    const sharedCat = await db.category.create({
      data: { nameEn: `SharedCat-${run}`, nameSk: `Spolocna-${run}` },
    });

    await call(adminToken, 'post', '/budgets')
      .send({
        cadence: 'MONTHLY',
        period: '2026-03',
        categoryId: privateCat.id,
        limitEur: '100.00',
        isRecurring: false,
      })
      .expect(201);

    await call(adminToken, 'post', '/budgets')
      .send({
        cadence: 'MONTHLY',
        period: '2026-03',
        categoryId: sharedCat.id,
        limitEur: '100.00',
        isRecurring: false,
      })
      .expect(201);

    // Spend 85 EUR on private account: ADMIN gets BUDGET_WARNING, ADULT gets nothing.
    await call(adminToken, 'post', '/transactions/expense')
      .send({
        accountId: privateAccount.id,
        categoryId: privateCat.id,
        currency: 'EUR',
        amount: '85.00',
        occurredOn: '2026-03-05',
        description: `Private spend 1 ${run}`,
      })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Second expense still below 100% (total 90 EUR) must NOT create a duplicate warning.
    await call(adminToken, 'post', '/transactions/expense')
      .send({
        accountId: privateAccount.id,
        categoryId: privateCat.id,
        currency: 'EUR',
        amount: '5.00',
        occurredOn: '2026-03-06',
        description: `Private spend 2 ${run}`,
      })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Spend 15 EUR more (total 105 EUR) triggers BUDGET_EXCEEDED once.
    await call(adminToken, 'post', '/transactions/expense')
      .send({
        accountId: privateAccount.id,
        categoryId: privateCat.id,
        currency: 'EUR',
        amount: '15.00',
        occurredOn: '2026-03-07',
        description: `Private spend 3 ${run}`,
      })
      .expect(201);

    // Allow async fire-and-forget budget hooks to finish.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const adminNotifs = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    const privateWarnings = adminNotifs.filter(
      (n: { kind: string; title: string }) =>
        n.kind === 'BUDGET_WARNING' && n.title.includes(`PrivateCat-${run}`),
    );
    const privateExceeded = adminNotifs.filter(
      (n: { kind: string; title: string }) =>
        n.kind === 'BUDGET_EXCEEDED' && n.title.includes(`PrivateCat-${run}`),
    );
    expect(privateWarnings).toHaveLength(1);
    expect(privateExceeded).toHaveLength(1);

    // ADULT has no access to privateAccount and must receive ZERO notifications for it.
    const adultNotifsBefore = (await call(adultToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    expect(
      adultNotifsBefore.filter((n: { title: string }) => n.title.includes(`PrivateCat-${run}`)),
    ).toHaveLength(0);

    // Now spend 85 EUR on sharedAccount: both get notified, and push payloads honor privacyMode.
    sentPushes.length = 0;
    await call(adminToken, 'post', '/transactions/expense')
      .send({
        accountId: sharedAccount.id,
        categoryId: sharedCat.id,
        currency: 'EUR',
        amount: '85.00',
        occurredOn: '2026-03-08',
        description: `Shared spend ${run}`,
      })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 250));

    const adminPush = sentPushes.find((p) => p.target.endpoint.includes(`admin-${run}`));
    const adultPush = sentPushes.find((p) => p.target.endpoint.includes(`adult-${run}`));
    expect(adminPush).toBeDefined();
    expect(adultPush).toBeDefined();
    // ADMIN has privacyMode=true -> must NOT leak category name or percent.
    expect(adminPush!.payload.title).not.toContain(`SharedCat-${run}`);
    expect(adminPush!.payload.body).not.toContain('85%');
    // ADULT has privacyMode=false -> includes category name and percent.
    expect(adultPush!.payload.title).toContain(`SharedCat-${run}`);
    expect(adultPush!.payload.body).toContain('85%');
  });

  it('routes BACKUP_FAILURE to ADMIN only and deduplicates LEAFLET_DEAL alerts', async () => {
    const run = randomUUID().slice(0, 8);
    await call(adminToken, 'put', '/notifications/preferences')
      .send({ enabled: true, backupFailures: true, leafletDeals: true })
      .expect(200);
    await call(adultToken, 'put', '/notifications/preferences')
      .send({ enabled: true, backupFailures: true, leafletDeals: true })
      .expect(200);
    await call(childToken, 'put', '/notifications/preferences')
      .send({ enabled: true, backupFailures: true, leafletDeals: true })
      .expect(200);

    await notificationsService.notify({
      kind: 'BACKUP_FAILURE',
      url: '/settings/backup',
      dedupeKey: `backup-fail-e2e-${run}`,
      roles: ['ADMIN'],
      params: { reason: 'CLOUD_UPLOAD_TIMEOUT' },
    });

    const adminItems = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    const adultItems = (await call(adultToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    const childItems = (await call(childToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    expect(adminItems.some((n: { kind: string; body: string }) => n.kind === 'BACKUP_FAILURE' && n.body.includes('CLOUD_UPLOAD_TIMEOUT'))).toBe(true);
    expect(adultItems.some((n: { kind: string }) => n.kind === 'BACKUP_FAILURE')).toBe(false);
    expect(childItems.some((n: { kind: string }) => n.kind === 'BACKUP_FAILURE')).toBe(false);

    // Deduplicated leaflet deal.
    const dealEvent = {
      kind: 'LEAFLET_DEAL' as const,
      url: '/shopping-lists',
      dedupeKey: `leaflet-e2e-${run}`,
      params: { productName: `Butter-${run}`, merchantName: 'Lidl' },
    };
    const first = await notificationsService.notify(dealEvent);
    const second = await notificationsService.notify(dealEvent);
    expect(first).toBeGreaterThanOrEqual(2); // ADMIN + ADULT
    expect(second).toBe(0);
  });

  it('handles zero-permission At-the-shop sessions, notifies only active shoppers, and auto-ends on linked receipt booking', async () => {
    const run = randomUUID().slice(0, 8);
    await call(adminToken, 'put', '/notifications/preferences')
      .send({ enabled: true, shoppingAtShop: true })
      .expect(200);
    await call(adultToken, 'put', '/notifications/preferences')
      .send({ enabled: true, shoppingAtShop: true })
      .expect(200);
    await call(childToken, 'put', '/notifications/preferences')
      .send({ enabled: true, shoppingAtShop: true })
      .expect(200);

    const list = (
      await call(adminToken, 'post', '/shopping-lists')
        .send({ name: `Groceries ${run}` })
        .expect(201)
    ).body;

    // 1. Adding an item with NO active shopping session produces zero SHOPPING_REQUEST notifications.
    await call(childToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ customName: `NoSessionItem-${run}`, quantity: '1' })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const adminBefore = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    expect(
      adminBefore.filter((n: { body: string }) => n.body.includes(`NoSessionItem-${run}`)),
    ).toHaveLength(0);

    // 2. ADMIN starts an "I'm at the shop" session on the list.
    const session = (
      await call(adminToken, 'post', `/shopping-lists/${list.id}/shop-session`)
        .send({ durationMinutes: 90 })
        .expect(201)
    ).body;
    expect(session.id).toBeTruthy();
    expect(session.listId).toBe(list.id);
    expect(session.expiresAt).toBeTruthy();

    // GET /shopping-lists reflects activeShoppers and myActiveSession.
    const listsAsAdmin = (await call(adminToken, 'get', '/shopping-lists').expect(200)).body;
    const foundAdmin = listsAsAdmin.find((l: { id: string }) => l.id === list.id);
    expect(foundAdmin.myActiveSession).toBeTruthy();
    expect(foundAdmin.activeShoppers).toHaveLength(1);
    expect(foundAdmin.activeShoppers[0].userId).toBe(adminId);

    // 3. CHILD adds an item -> ADMIN (active shopper) gets notified, CHILD (actor) does not, ADULT (not at shop) does not.
    await call(childToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ customName: `FreshMilk-${run}`, quantity: '1' })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const adminAfterChild = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    const adultAfterChild = (await call(adultToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    const childAfterChild = (await call(childToken, 'get', '/notifications?limit=50').expect(200)).body.items;

    expect(
      adminAfterChild.filter(
        (n: { kind: string; body: string }) =>
          n.kind === 'SHOPPING_REQUEST' && n.body.includes(`FreshMilk-${run}`),
      ),
    ).toHaveLength(1);
    expect(
      adultAfterChild.filter((n: { body: string }) => n.body.includes(`FreshMilk-${run}`)),
    ).toHaveLength(0);
    expect(
      childAfterChild.filter((n: { body: string }) => n.body.includes(`FreshMilk-${run}`)),
    ).toHaveLength(0);

    // 4. ADMIN adds their own item -> must NOT self-notify.
    await call(adminToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ customName: `SelfItem-${run}`, quantity: '1' })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const adminAfterSelf = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    expect(
      adminAfterSelf.filter((n: { body: string }) => n.body.includes(`SelfItem-${run}`)),
    ).toHaveLength(0);

    // 5. Ending the session stops notifications.
    await call(adminToken, 'delete', `/shopping-lists/${list.id}/shop-session`).expect(204);
    await call(childToken, 'post', `/shopping-lists/${list.id}/items`)
      .send({ customName: `AfterEndItem-${run}`, quantity: '1' })
      .expect(201);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const adminAfterEnd = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body.items;
    expect(
      adminAfterEnd.filter((n: { body: string }) => n.body.includes(`AfterEndItem-${run}`)),
    ).toHaveLength(0);

    // 6. Restart session, then book a receipt linked to this shoppingListId -> session auto-ends!
    await call(adminToken, 'post', `/shopping-lists/${list.id}/shop-session`)
      .send({ durationMinutes: 90 })
      .expect(201);

    const acc = (
      await call(adminToken, 'post', '/accounts')
        .send({
          name: `Shop Receipt Acc ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '200.00',
          openingDate: '2025-01-01',
          ownerPersonIds: [adminPersonId],
          othersAccess: 'READ',
        })
        .expect(201)
    ).body;

    const uid = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
    const ekasa = app.get(EkasaClient);
    const origFetch = ekasa.fetchFn;
    ekasa.fetchFn = async () =>
      Response.json({
        returnValue: 0,
        receipt: {
          receiptId: uid,
          ico: '12345678',
          issueDate: '10.03.2026 14:30:00',
          totalPrice: 4.5,
          organization: { name: 'Billa', ico: '12345678' },
          items: [{ name: 'Milk', quantity: 1, price: 4.5, itemType: 'K' }],
        },
      });

    try {
      await call(adminToken, 'post', '/receipts')
        .send({ qrPayload: uid, accountId: acc.id, shoppingListId: list.id })
        .expect(201);
    } finally {
      ekasa.fetchFn = origFetch;
    }

    const listsAfterReceipt = (await call(adminToken, 'get', '/shopping-lists').expect(200)).body;
    const foundAfterReceipt = listsAfterReceipt.find((l: { id: string }) => l.id === list.id);
    expect(foundAfterReceipt.myActiveSession).toBeNull();
    expect(foundAfterReceipt.activeShoppers).toHaveLength(0);
  });

  it('sends RECEIPT_ATTENTION on unreadable QR and CHILD uploads, and supports read / read-all / isolation', async () => {
    await call(adminToken, 'put', '/notifications/preferences')
      .send({ enabled: true, receiptInbox: true })
      .expect(200);

    // CHILD uploads a blank PNG -> returns 400 QR_NOT_FOUND, creates Inbox item, and dispatches RECEIPT_ATTENTION.
    const blankPng = await makeBlankPng();
    const uploadRes = await request(app.getHttpServer())
      .post(`${API}/receipts/image`)
      .set('Authorization', childToken)
      .attach('file', blankPng, { filename: 'receipt.png', contentType: 'image/png' })
      .expect(400);
    expect(uploadRes.body.error).toBe('QR_NOT_FOUND');

    await new Promise((resolve) => setTimeout(resolve, 150));

    const feed = (await call(adminToken, 'get', '/notifications?limit=50').expect(200)).body;
    const attention = feed.items.find(
      (n: { kind: string }) => n.kind === 'RECEIPT_ATTENTION',
    );
    expect(attention).toBeDefined();

    // Unread count reflects unread items.
    const countBefore = (await call(adminToken, 'get', '/notifications/unread-count').expect(200)).body;
    expect(countBefore.unread).toBeGreaterThanOrEqual(1);

    // Cross-user isolation: ADULT cannot mark ADMIN's notification as read.
    await call(adultToken, 'post', `/notifications/${attention.id}/read`).expect(404);

    // ADMIN marks single notification read.
    await call(adminToken, 'post', `/notifications/${attention.id}/read`).expect(200);
    const countAfterOne = (await call(adminToken, 'get', '/notifications/unread-count').expect(200)).body;
    expect(countAfterOne.unread).toBe(countBefore.unread - 1);

    // ADMIN marks all read.
    await call(adminToken, 'post', '/notifications/read-all').expect(200);
    const countAfterAll = (await call(adminToken, 'get', '/notifications/unread-count').expect(200)).body;
    expect(countAfterAll.unread).toBe(0);

    // Keep unused IDs checked for TypeScript lint cleanliness.
    expect(adultId).toBeTruthy();
    expect(childId).toBeTruthy();
  });
});
