import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient, ekasaDayKey } from '../src/receipts/ekasa.client.js';
import { ReceiptsService } from '../src/receipts/receipts.service.js';
import { RedisService } from '../src/redis/redis.module.js';
import { configureApp } from '../src/setup.js';
import { qrPng } from './qr-png.js';

/**
 * EPIC-004 slice B: receipt photos, CHILD uploads, UNREADABLE_QR and ACCOUNT_REQUIRED.
 * The network is replaced by a fake fetch. Receipts and photos here are invented.
 */
const RUN = `up${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;
const API = '/api/v1';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(32, '0');
let uidCounter = (Date.now() % 1_000_000_000) + 500_000_000;
const newUid = () => `O-${hex(++uidCounter)}`;

const ekasaBody = (uid: string, total: number) => ({
  returnValue: 0,
  receipt: {
    receiptId: uid,
    ico: '87654321',
    issueDate: '16.03.2026 10:00:00',
    totalPrice: total,
    type: 'PD',
    cashRegisterCode: '88800000000000002',
    items: [{ itemType: 'K', vatRate: 5, name: 'Mlieko 1l', quantity: 1, price: total }],
    organization: { ico: '87654321', name: `Upload Shop ${RUN}`, streetName: 'Hlavná', propertyRegistrationNumber: '1', municipality: 'Košice', postalCode: '04001' },
    unit: { streetName: 'Obchodná', propertyRegistrationNumber: '5', buildingNumber: '2', municipality: 'Prešov', postalCode: '08001', name: null },
  },
});

describe('MONET receipt photos and CHILD uploads (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let ekasa: EkasaClient;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let adult: string;
  let child: string;
  let accountId: string;
  let personId: string;
  let calls: string[] = [];
  let reply: { status?: number; body?: unknown } = {};

  let ipCounter = 0;
  const nextIp = () => `10.${(ipCounter++ % 200) + 20}.${Date.now() % 250}.${(ipCounter * 13) % 250}`;
  const token = async (e: string) =>
    (await request(server).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: e, password: PASSWORD }).expect(200)).body
      .accessToken as string;
  const as = (t: string) => ({
    get: (url: string) => request(server).get(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    post: (url: string) => request(server).post(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    put: (url: string) => request(server).put(`${API}${url}`).set('Authorization', `Bearer ${t}`),
  });
  const serve = (uid: string, total: number) => {
    reply = { status: 200, body: ekasaBody(uid, total) };
  };
  const upload = (t: string, photo: Buffer, fields: Record<string, string> = {}, fileName = 'IMG_0001.png') => {
    let r = as(t).post('/receipts/image');
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', photo, fileName);
  };
  const unreadable = (name: string) =>
    prisma.inboxItem.findMany({ where: { type: 'UNREADABLE_QR', payload: { path: ['fileName'], equals: name } } });
  const blankPng = () => sharp({ create: { width: 300, height: 300, channels: 3, background: '#ffffff' } }).png().toBuffer();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    (app as unknown as { set(k: string, v: unknown): void }).set('trust proxy', true);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    ekasa = app.get(EkasaClient);

    ekasa.fetchFn = (async (_url: unknown, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? init.body : '');
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
    }) as typeof fetch;

    const passwordHash = await hashPassword(PASSWORD);
    await prisma.user.createMany({
      data: [
        { email: email('adult'), passwordHash, role: 'ADULT' },
        { email: email('child'), passwordHash, role: 'CHILD' },
      ],
    });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
    await prisma.person.create({ data: { name: `Account owner ${RUN}`, userId: owner.id } });
    adult = await token(email('adult'));
    child = await token(email('child'));

    accountId = (
      await as(adult)
        .post('/accounts')
        .send({ name: `Card ${RUN}`, type: 'BANK', currency: 'EUR', openingBalance: '100.00', openingDate: '2026-01-01' })
        .expect(201)
    ).body.id;
    personId = (await prisma.person.create({ data: { name: `Kid ${RUN}` } })).id;

    const cat = await prisma.category.findFirst();
    const product = await prisma.product.create({ data: { name: `Upload Product ${RUN}`, categoryId: cat?.id ?? null } });
    await prisma.itemMapping.create({ data: { normalizedName: 'mlieko 1l', productId: product.id, source: 'MANUAL' } });
  });

  beforeEach(async () => {
    calls = [];
    reply = {};
    await redis.client.del('ekasa:slot', 'ekasa:rejections', 'ekasa:paused');
  });

  afterAll(async () => {
    const keys = await redis.client.keys('login:fail:*');
    if (keys.length) await redis.client.del(...keys);
    await redis.client.del('ekasa:slot', 'ekasa:rejections', 'ekasa:paused');
    await app.close();
  });

  describe('photo import by an adult', () => {
    it('creates the receipt and its one transaction from a photo', async () => {
      const uid = newUid();
      serve(uid, 2.5);
      const res = await upload(adult, await qrPng(uid), { accountId }).expect(201);

      expect(calls).toEqual([JSON.stringify({ receiptId: uid })]);
      expect(res.body.status).toBe('PROCESSED');
      expect(res.body.accountId).toBe(accountId);
      expect(res.body.transactionId).toEqual(expect.any(String));
    });

    it('reads a JPEG', async () => {
      const uid = newUid();
      serve(uid, 1.1);
      const jpeg = await sharp(await qrPng(uid)).jpeg().toBuffer();
      await upload(adult, jpeg, { accountId }, 'photo.jpg').expect(201);
    });

    it('accepts capture without an account and books once on adult assignment', async () => {
      await as(adult).post('/receipts/image').field('accountId', accountId).expect(400);
      expect(calls).toHaveLength(0);
      const uid = newUid();
      serve(uid, 2.5);
      const { body: result } = await upload(adult, await qrPng(uid), { beneficiaryId: personId, affectsBalance: 'false' }).expect(201);
      expect(result).toMatchObject({ status: 'NEEDS_REVIEW', accountId: null, transactionId: null });
      const { body: inbox } = await as(adult).get(`/inbox?receiptId=${result.id}&type=ACCOUNT_REQUIRED`).expect(200);
      expect(inbox.items).toHaveLength(1);
      const pay = { accountId, beneficiaryId: personId, updatedAt: result.updatedAt };
      await as(child).put(`/receipts/${result.id}/payment`).send(pay).expect(403);
      const { body: booked } = await as(adult).put(`/receipts/${result.id}/payment`).send(pay).expect(200);
      expect(booked).toMatchObject({ status: 'PROCESSED', accountId, transactionId: expect.any(String), affectsBalance: false });
      await as(adult).post(`/inbox/${inbox.items[0].id}/resolve`).send({ accountId }).expect(409);
      await as(adult).put(`/receipts/${result.id}/payment`).send(pay).expect(409);
      expect(await prisma.transaction.count({ where: { receiptId: result.id } })).toBe(1);
    });

    it('corrects payment using the booked expense and keeps explicit line beneficiaries', async () => {
      const uid = newUid();
      const body = ekasaBody(uid, 4);
      body.receipt.items = [
        { itemType: 'K', vatRate: 5, name: 'Mlieko 1l', quantity: 1, price: 4.5 },
        { itemType: 'Z', vatRate: 5, name: 'Discount', quantity: 1, price: -0.5 },
      ];
      reply = { status: 200, body };
      const { body: imported } = await as(adult).post('/receipts').send({ qrPayload: uid, accountId, beneficiaryId: personId }).expect(201);
      const other = (await as(adult).post('/accounts').send({
        name: `Second card ${RUN}`, type: 'BANK', currency: 'EUR', openingBalance: '0', openingDate: '2026-01-01',
      }).expect(201)).body;
      await as(adult).put(`/receipt-items/${imported.items[0].id}`).send({ beneficiaryId: personId }).expect(200);
      const detail = (await as(adult).get(`/receipts/${imported.id}`).expect(200)).body;
      const path = `/receipts/${imported.id}/payment`;
      const payment = { accountId: other.id, beneficiaryId: null, updatedAt: detail.updatedAt };
      const outcomes = await Promise.all([as(adult).put(path).send(payment), as(adult).put(path).send(payment)]);
      expect(outcomes.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
      const final = (await as(adult).get(`/receipts/${imported.id}`).expect(200)).body;
      expect(final).toMatchObject({
        accountId: other.id, transactionId: imported.transactionId, beneficiaryId: null,
        items: [{ beneficiaryId: personId, totalPrice: '4.50' }, { beneficiaryId: null, totalPrice: '-0.50' }],
      });
      const expense = (await as(adult).get(`/transactions/${imported.transactionId}`).expect(200)).body;
      expect(expense).toMatchObject({ accountId: other.id, beneficiaryId: null, amount: '4.00' });
      expect(await prisma.auditLog.count({ where: { entityId: imported.id, action: 'receipt.correct_payment' } })).toBe(1);
    });

    it('records a second upload of the same photo as a DUPLICATE, with no second transaction', async () => {
      const uid = newUid();
      serve(uid, 3.3);
      const photo = await qrPng(uid);
      const first = await upload(adult, photo, { accountId }).expect(201);
      const second = await upload(adult, photo, { accountId }).expect(201);
      expect(second.body.status).toBe('DUPLICATE');
      expect(second.body.duplicateOfReceiptId).toBe(first.body.id);
      expect(await prisma.transaction.count({ where: { receiptId: { in: [first.body.id, second.body.id] } } })).toBe(1);
    });

    it('keeps a failed receipt with its uid, and reprocess finishes it without any image', async () => {
      const uid = newUid();
      reply = { status: 500 };
      const failed = await upload(adult, await qrPng(uid), { accountId }).expect(201);
      expect(failed.body.status).toBe('FAILED');

      serve(uid, 4.4);
      const done = await as(adult).post(`/receipts/${failed.body.id}/reprocess`).expect(200);
      expect(done.body.status).toBe('PROCESSED');
      expect(done.body.id).toBe(failed.body.id);
    });
  });

  describe('files that are not usable', () => {
    it('rejects a file that is not an image, whatever its name says', async () => {
      const name = `receipt-${RUN}.jpg`;
      const res = await upload(adult, Buffer.from('%PDF-1.7 hello'), { accountId }, name).expect(415);
      expect(res.body.error).toBe('UNSUPPORTED_IMAGE_TYPE');
      expect(await unreadable(name)).toHaveLength(0);
    });

    it('rejects a file over 15 MB with 413', async () => {
      const big = Buffer.alloc(15 * 1024 * 1024 + 1024, 1);
      const res = await upload(adult, big, { accountId }, 'huge.jpg').expect(413);
      expect(res.body.error).toBe('PAYLOAD_TOO_LARGE');
    });

    it('rejects unexpected fields', async () => {
      await upload(adult, await qrPng(newUid()), { accountId, role: 'ADMIN' }).expect(400);
    });
  });

  describe('a photo without a readable receipt code', () => {
    it('creates no receipt, and saves only the file name in one UNREADABLE_QR item', async () => {
      const blank = await blankPng();
      const name = `bez-qr-č-${RUN}.png`;
      const receiptsBefore = await prisma.receipt.count();

      const res = await upload(adult, blank, { accountId }, name).expect(400);
      expect(res.body.error).toBe('QR_NOT_FOUND');
      expect(await prisma.receipt.count()).toBe(receiptsBefore);
      expect(calls).toHaveLength(0);

      const items = await unreadable(name);
      expect(items).toHaveLength(1);
      expect(items[0].status).toBe('OPEN');
      expect(items[0].payload).toMatchObject({ fileName: name, reason: 'QR_NOT_FOUND' });
      expect(JSON.stringify(items[0].payload)).not.toMatch(/base64|iVBOR/);

      // The same bad file again gives a second item, not a unique error.
      await upload(adult, blank, { accountId }, name).expect(400);
      expect(await unreadable(name)).toHaveLength(2);

      const audit = await prisma.auditLog.findMany({ where: { entityType: 'inbox_item' } });
      expect(JSON.stringify(audit, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(name);
    });

    it('says NOT_A_RECEIPT_QR for a QR code of something else, and sends nothing to eKasa', async () => {
      const res = await upload(adult, await qrPng('https://example.com/x'), { accountId }, `other-${RUN}.png`).expect(400);
      expect(res.body.error).toBe('NOT_A_RECEIPT_QR');
      expect(calls).toHaveLength(0);
    });

    it('lets an adult type the identifier from the printed receipt and resolve the item', async () => {
      const name = `resolve-${RUN}.png`;
      await upload(adult, await blankPng(), { accountId }, name).expect(400);
      const [item] = await unreadable(name);

      await as(adult).post(`/inbox/${item.id}/resolve`).send({ accountId }).expect(400); // needs qrPayload

      const uid = newUid();
      serve(uid, 6.6);
      await as(adult).post(`/inbox/${item.id}/resolve`).send({ qrPayload: `UID:${uid}`, accountId }).expect(200);

      expect((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('RESOLVED');
      const receipt = await prisma.receipt.findFirstOrThrow({ where: { uid } });
      expect(receipt.status).toBe('PROCESSED');
    });

    it('keeps the item open when the typed identifier cannot be read from eKasa, and closes it after a retry', async () => {
      const name = `failed-${RUN}.png`;
      await upload(adult, await blankPng(), { accountId }, name).expect(400);
      const [item] = await unreadable(name);

      const uid = newUid();
      reply = { status: 500 };
      const res = await as(adult).post(`/inbox/${item.id}/resolve`).send({ qrPayload: uid, accountId }).expect(422);
      expect(res.body.error).toBe('IMPORT_FAILED');
      expect((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('OPEN');

      // A retry of the failed receipt through the same item finishes it.
      serve(uid, 5.5);
      await as(adult).post(`/inbox/${item.id}/resolve`).send({ qrPayload: uid, accountId }).expect(200);
      expect((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('RESOLVED');
      expect(await prisma.transaction.count({ where: { receipt: { uid } } })).toBe(1);
    });

    it('imports a manually entered identifier only once when two requests resolve the same item', async () => {
      const name = `parallel-resolve-${RUN}.png`;
      await upload(adult, await blankPng(), { accountId }, name).expect(400);
      const [item] = await unreadable(name);
      const uid = newUid();
      serve(uid, 6.6);
      const resolve = () => as(adult).post(`/inbox/${item.id}/resolve`).send({ qrPayload: uid, accountId });

      const results = await Promise.all([resolve(), resolve()]);
      expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await prisma.receipt.count({ where: { uid } })).toBe(1);
    });

    it('closes the item for a duplicate of a receipt that was already imported', async () => {
      const uid = newUid();
      serve(uid, 1.1);
      await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      const name = `dup-${RUN}.png`;
      await upload(adult, await blankPng(), { accountId }, name).expect(400);
      const [item] = await unreadable(name);
      await as(adult).post(`/inbox/${item.id}/resolve`).send({ qrPayload: uid, accountId }).expect(200);
      expect((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('RESOLVED');
    });

    it('keeps the file name out of the audit trail when an item is resolved or dismissed', async () => {
      const resolved = `audit-res-${RUN}.png`;
      const dismissed = `audit-dis-${RUN}.png`;
      await upload(adult, await blankPng(), { accountId }, resolved).expect(400);
      await upload(adult, await blankPng(), { accountId }, dismissed).expect(400);
      const [a] = await unreadable(resolved);
      const [b] = await unreadable(dismissed);

      const uid = newUid();
      serve(uid, 1.3);
      await as(adult).post(`/inbox/${a.id}/resolve`).send({ qrPayload: uid, accountId }).expect(200);
      await as(adult).post(`/inbox/${b.id}/dismiss`).send({}).expect(200);

      const rows = await prisma.auditLog.findMany({ where: { entityType: 'inbox_item', entityId: { in: [a.id, b.id] } } });
      expect(rows.map((r) => r.action).sort()).toEqual(['inbox_item.dismiss', 'inbox_item.resolve']);
      const text = JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
      expect(text).not.toContain(resolved);
      expect(text).not.toContain(dismissed);
    });
  });

  describe('CHILD uploads', () => {
    it('lists active person names, and only names, for a CHILD', async () => {
      const res = await as(child).get('/persons/names').expect(200);
      const kid = (res.body as { id: string; name: string }[]).find((p) => p.id === personId);
      expect(kid).toEqual({ id: personId, name: `Kid ${RUN}` });
      for (const p of res.body) expect(Object.keys(p).sort()).toEqual(['id', 'name']);
      await as(child).get('/persons').expect(403);
    });

    it('rejects an account from a CHILD', async () => {
      await upload(child, await qrPng(newUid()), { accountId }).expect(400);
      await as(child).post('/receipts').send({ qrPayload: newUid(), accountId }).expect(400);
      expect(calls).toHaveLength(0);
    });

    it('imports a photo without an account, creates ACCOUNT_REQUIRED, and returns a reduced response', async () => {
      const uid = newUid();
      serve(uid, 7.7);
      const res = await upload(child, await qrPng(uid), { beneficiaryId: personId }).expect(201);

      expect(Object.keys(res.body).sort()).toEqual(['failureReason', 'id', 'status']);
      expect(res.body.status).toBe('NEEDS_REVIEW');

      const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(receipt.accountId).toBeNull();
      expect(receipt.beneficiaryId).toBe(personId);
      expect(await prisma.transaction.count({ where: { receiptId: receipt.id } })).toBe(0);
      expect(await prisma.inboxItem.count({ where: { type: 'ACCOUNT_REQUIRED', entityId: receipt.id, status: 'OPEN' } })).toBe(1);
    });

    it('an adult picks the account from the Inbox, which creates the one transaction', async () => {
      const uid = newUid();
      serve(uid, 8.8);
      const res = await as(child).post('/receipts').send({ qrPayload: uid }).expect(201);
      const item = await prisma.inboxItem.findFirstOrThrow({ where: { type: 'ACCOUNT_REQUIRED', entityId: res.body.id } });

      await as(child).post(`/inbox/${item.id}/resolve`).send({ accountId }).expect(403);
      await as(adult).post(`/inbox/${item.id}/resolve`).send({}).expect(400);
      await as(adult).post(`/inbox/${item.id}/resolve`).send({ accountId }).expect(200);

      const tx = await prisma.transaction.findMany({ where: { receiptId: res.body.id } });
      expect(tx).toHaveLength(1);
      expect(tx[0].accountId).toBe(accountId);
      expect(tx[0].amount.toFixed(2)).toBe('8.80');
      const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(receipt.status).toBe('PROCESSED');
    });

    it('records the CHILD as the importer', async () => {
      const uid = newUid();
      serve(uid, 1.2);
      const res = await as(child).post('/receipts').send({ qrPayload: uid }).expect(201);
      const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id } });
      const kid = await prisma.user.findFirstOrThrow({ where: { email: email('child') } });
      expect(receipt.importedBy).toBe(kid.id);
    });

    it('gives a CHILD only the status of a duplicate', async () => {
      const uid = newUid();
      serve(uid, 2.2);
      await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      const res = await as(child).post('/receipts').send({ qrPayload: uid }).expect(201);
      expect(res.body).toEqual({ id: expect.any(String), status: 'DUPLICATE', failureReason: null });
    });

    it('rejects an unknown or inactive beneficiary with 400', async () => {
      const unknown = '0192a000-0000-7000-8000-00000000ffff';
      await as(child).post('/receipts').send({ qrPayload: newUid(), beneficiaryId: unknown }).expect(400);
      const retired = await prisma.person.create({ data: { name: `Retired ${RUN}`, isActive: false } });
      await as(child).post('/receipts').send({ qrPayload: newUid(), beneficiaryId: retired.id }).expect(400);
      await upload(child, await qrPng(newUid()), { beneficiaryId: retired.id }).expect(400);
      expect(calls).toHaveLength(0);
    });

    it('never retries an adult FAILED receipt for a CHILD: it is a DUPLICATE with no transaction', async () => {
      const uid = newUid();
      reply = { status: 500 };
      const failed = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      expect(failed.body.status).toBe('FAILED');

      serve(uid, 9.9);
      calls = [];
      const viaCode = await as(child).post('/receipts').send({ qrPayload: uid }).expect(201);
      const viaPhoto = await upload(child, await qrPng(uid)).expect(201);
      for (const res of [viaCode, viaPhoto]) {
        expect(res.body).toEqual({ id: expect.any(String), status: 'DUPLICATE', failureReason: null });
      }
      expect(calls).toHaveLength(0);
      expect(await prisma.transaction.count({ where: { receiptId: failed.body.id } })).toBe(0);
      expect((await prisma.receipt.findUniqueOrThrow({ where: { id: failed.body.id } })).status).toBe('FAILED');

      // An adult can still retry it.
      const done = await as(adult).post(`/receipts/${failed.body.id}/reprocess`).expect(200);
      expect(done.body.status).toBe('PROCESSED');
    });

    it('cannot dismiss ACCOUNT_REQUIRED, and the adult chooses the beneficiary while picking the account', async () => {
      const uid = newUid();
      serve(uid, 3.3);
      const res = await as(child).post('/receipts').send({ qrPayload: uid }).expect(201);
      const item = await prisma.inboxItem.findFirstOrThrow({ where: { type: 'ACCOUNT_REQUIRED', entityId: res.body.id } });

      const dismissal = await as(adult).post(`/inbox/${item.id}/dismiss`).send({}).expect(400);
      expect(dismissal.body.error).toBe('ACCOUNT_REQUIRED_CANNOT_BE_DISMISSED');
      expect((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('OPEN');

      const retired = await prisma.person.create({ data: { name: `Gone ${RUN}`, isActive: false } });
      await as(adult).post(`/inbox/${item.id}/resolve`).send({ accountId, beneficiaryId: retired.id }).expect(400);
      expect(await prisma.transaction.count({ where: { receiptId: res.body.id } })).toBe(0);

      await as(adult).post(`/inbox/${item.id}/resolve`).send({ accountId, beneficiaryId: personId }).expect(200);
      const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(receipt.beneficiaryId).toBe(personId);
      const tx = await prisma.transaction.findFirstOrThrow({ where: { receiptId: res.body.id } });
      expect(tx.beneficiaryId).toBe(personId);
    });

    it('lets an adult assign a child receipt to the whole household', async () => {
      const uid = newUid();
      serve(uid, 3.3);
      const res = await as(child).post('/receipts').send({ qrPayload: uid, beneficiaryId: personId }).expect(201);
      const item = await prisma.inboxItem.findFirstOrThrow({ where: { type: 'ACCOUNT_REQUIRED', entityId: res.body.id } });

      await as(adult).post(`/inbox/${item.id}/resolve`).send({ accountId, beneficiaryId: null }).expect(200);
      const receipt = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id }, include: { transaction: true } });
      expect(receipt.beneficiaryId).toBeNull();
      expect(receipt.transaction?.accountId).toBe(accountId);
      expect(receipt.transaction?.beneficiaryId).toBeNull();
    });

    it('the database refuses a transaction on a receipt without an account, in any status', async () => {
      const receipt = await prisma.receipt.create({ data: { uid: newUid(), status: 'NEEDS_REVIEW', importedBy: (await prisma.user.findFirstOrThrow({ where: { email: email('child') } })).id } });
      const data = {
        type: 'EXPENSE' as const,
        accountId,
        currency: 'EUR' as const,
        amount: '1.00',
        accountAmount: '1.00',
        amountEur: '1.00',
        occurredOn: new Date('2026-03-16'),
        receiptId: receipt.id,
        createdBy: (await prisma.user.findFirstOrThrow({ where: { email: email('adult') } })).id,
      };
      await expect(prisma.transaction.create({ data })).rejects.toThrow();

      await prisma.receipt.update({ where: { id: receipt.id }, data: { accountId } });
      const booked = await prisma.$transaction(async (tx) => {
        const transaction = await tx.transaction.create({ data });
        // A second connection cannot clear the account while this booking is still uncommitted.
        await expect(prisma.$transaction(async (other) => {
          await other.$executeRaw`SET LOCAL lock_timeout = '200ms'`;
          await other.receipt.update({ where: { id: receipt.id }, data: { accountId: null } });
        })).rejects.toThrow(/lock timeout/i);
        return transaction;
      });
      await expect(prisma.receipt.update({ where: { id: receipt.id }, data: { accountId: null } })).rejects.toThrow();
      expect(booked.receiptId).toBe(receipt.id);
    });

    it('keeps every other money endpoint closed to a CHILD', async () => {
      for (const url of ['/receipts', '/accounts', '/transactions', '/inbox', '/products']) {
        await as(child).get(url).expect(403);
      }
    });
  });

  describe('lists, names and the daily cap', () => {
    it('filters the list by merchant name, date and status, and shows the merchant name', async () => {
      const uid = newUid();
      serve(uid, 9.9);
      const made = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);

      const byName = await as(adult).get(`/receipts?merchant=${encodeURIComponent(`upload shop ${RUN}`.toUpperCase())}`).expect(200);
      expect(byName.body.items.map((r: { id: string }) => r.id)).toContain(made.body.id);
      expect(byName.body.items[0].merchantName).toBe(`Upload Shop ${RUN}`);

      const day = await as(adult).get('/receipts?from=2026-03-16&to=2026-03-16&status=PROCESSED').expect(200);
      expect(day.body.items.map((r: { id: string }) => r.id)).toContain(made.body.id);
      const other = await as(adult).get('/receipts?from=2026-03-17').expect(200);
      expect(other.body.items.map((r: { id: string }) => r.id)).not.toContain(made.body.id);

      await as(adult).get('/receipts?from=yesterday').expect(400);
      await as(adult).get('/receipts?from=2026-02-30').expect(400);
    });

    it('shows product names on the items of the detail', async () => {
      const uid = newUid();
      serve(uid, 1.4);
      const made = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      const detail = await as(adult).get(`/receipts/${made.body.id}`).expect(200);
      expect(detail.body.items[0].productName).toEqual(expect.any(String));
      expect(detail.body.items[0].variantName).toBeNull();
    });

    it('reports the lookup status to adults only', async () => {
      const res = await as(adult).get('/receipts/lookup-status').expect(200);
      expect(res.body).toEqual({ paused: false, usedToday: expect.any(Number), dailyCap: expect.any(Number) });
      await as(child).get('/receipts/lookup-status').expect(403);
    });

    it('stops lookups at the daily cap without calling eKasa, and a retry works after it', async () => {
      const key = ekasaDayKey();
      const before = await redis.client.get(key);
      const cap = (await as(adult).get('/receipts/lookup-status').expect(200)).body.dailyCap as number;
      await redis.client.set(key, String(cap));
      try {
        expect((await as(adult).get('/receipts/lookup-status').expect(200)).body.paused).toBe(true);
        const uid = newUid();
        serve(uid, 2.1);
        const blocked = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
        expect(blocked.body.status).toBe('FAILED');
        expect(blocked.body.failureReason).toBe('FS_BLOCKED');
        expect(calls).toHaveLength(0);

        await redis.client.set(key, '0');
        const done = await as(adult).post(`/receipts/${blocked.body.id}/reprocess`).expect(200);
        expect(done.body.status).toBe('PROCESSED');
      } finally {
        if (before === null) await redis.client.del(key);
        else await redis.client.set(key, before);
      }
    });
  });

  describe('memory only', () => {
    it('leaves no upload file in the temp directory', async () => {
      const before = new Set(readdirSync(tmpdir()));
      const uid = newUid();
      serve(uid, 1.5);
      await upload(adult, await qrPng(uid), { accountId }).expect(201);
      await upload(adult, Buffer.from('not an image at all'), { accountId }).expect(415);
      const added = readdirSync(tmpdir()).filter((f) => !before.has(f) && /^(multer|upload|[0-9a-f]{32}$)/i.test(f));
      expect(added).toEqual([]);
    });

    it('releases the photo buffer once it is decoded, before eKasa is called', async () => {
      const uid = newUid();
      serve(uid, 1.6);
      const file: { buffer?: Buffer; originalname: string } = { buffer: await qrPng(uid), originalname: 'x.png' };
      const original = ekasa.fetchFn;
      let heldDuringLookup: boolean | null = null;
      ekasa.fetchFn = (async (...args: Parameters<typeof fetch>) => {
        heldDuringLookup = file.buffer !== undefined;
        return (original as typeof fetch)(...args);
      }) as typeof fetch;
      try {
        const adultUser = await prisma.user.findFirstOrThrow({ where: { email: email('adult') } });
        const res = await app.get(ReceiptsService).importImage(file, { accountId }, adultUser.id);
        expect(res.status).toBe('PROCESSED');
      } finally {
        ekasa.fetchFn = original;
      }
      expect(heldDuringLookup).toBe(false);
      expect(file.buffer).toBeUndefined();
    });
  });

  describe('Idempotency-Key', () => {
    it('returns the original receipt on retry without creating a DUPLICATE or POSSIBLE_DUPLICATE item', async () => {
      const uid = newUid();
      const key = `offline-sync-${RUN}-1`;
      serve(uid, 9.45);

      const first = await as(adult)
        .post('/receipts')
        .set('Idempotency-Key', key)
        .send({ qrPayload: uid, accountId })
        .expect(201);
      expect(first.body.status).toBe('PROCESSED');

      const second = await as(adult)
        .post('/receipts')
        .set('Idempotency-Key', key)
        .send({ qrPayload: uid, accountId })
        .expect(201);

      expect(second.body.id).toBe(first.body.id);
      expect(second.body.status).toBe('PROCESSED');
      expect(calls).toHaveLength(1);
      expect(await prisma.receipt.count({ where: { uid } })).toBe(1);
      expect(await prisma.inboxItem.count({ where: { type: 'POSSIBLE_DUPLICATE', entityId: first.body.id } })).toBe(0);
    });

    it('replays POST /receipts/image with the same Idempotency-Key and scopes keys per user', async () => {
      const uid = newUid();
      const key = `offline-img-${RUN}-2`;
      serve(uid, 4.1);
      const png = await qrPng(uid);

      const first = await upload(adult, png, { accountId }).set('Idempotency-Key', key).expect(201);
      const replay = await upload(adult, png, { accountId }).set('Idempotency-Key', key).expect(201);
      expect(replay.body.id).toBe(first.body.id);
      expect(calls).toHaveLength(1);

      // Different user can use the same key value independently (results in child DUPLICATE for same UID, not key collision).
      const childRes = await as(child)
        .post('/receipts')
        .set('Idempotency-Key', key)
        .send({ qrPayload: uid })
        .expect(201);
      expect(childRes.body.id).not.toBe(first.body.id);
      expect(childRes.body.status).toBe('DUPLICATE');

      // Invalid key format is rejected.
      await as(adult)
        .post('/receipts')
        .set('Idempotency-Key', 'bad')
        .send({ qrPayload: newUid(), accountId })
        .expect(400);
    });
  });
});
