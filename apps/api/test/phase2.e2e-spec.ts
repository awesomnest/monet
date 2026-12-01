import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { RedisService } from '../src/redis/redis.module.js';
import { configureApp } from '../src/setup.js';

/**
 * Phase 2 integration tests: receipt import. The network is replaced by a fake fetch, so eKasa
 * is never contacted. All receipts here are invented.
 */
const RUN = `p2${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;
const API = '/api/v1';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(32, '0');
let uidCounter = Date.now() % 1_000_000_000;
const newUid = () => `O-${hex(++uidCounter)}`;

interface Line {
  name: string;
  itemType?: string;
  quantity: number;
  price: number;
  vatRate?: number;
}
function ekasaBody(uid: string, total: number, items: Line[], extra: Record<string, unknown> = {}) {
  return {
    returnValue: 0,
    receipt: {
      receiptId: uid,
      ico: '12345678',
      issueDate: '15.03.2026 14:05:09',
      totalPrice: total,
      type: 'PD',
      cashRegisterCode: '88800000000000001',
      items: items.map((i) => ({ itemType: 'K', vatRate: 5, ...i })),
      organization: { ico: '12345678', name: `Test Shop ${RUN}`, streetName: 'Hlavná', propertyRegistrationNumber: '1', municipality: 'Košice', postalCode: '04001' },
      unit: { streetName: 'Obchodná', propertyRegistrationNumber: '5', buildingNumber: '2', municipality: 'Prešov', postalCode: '08001', name: null },
      ...extra,
    },
  };
}

type Reply = { status?: number; body?: unknown; text?: string; throws?: Error };

describe('MONET API phase 2 receipts (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let ekasa: EkasaClient;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let adult: string;
  let child: string;
  let accountId: string;
  let usdAccountId: string;
  let calls: string[] = [];
  let reply: Reply = {};

  let ipCounter = 0;
  const nextIp = () => `10.${(ipCounter++ % 200) + 20}.${Date.now() % 250}.${(ipCounter * 11) % 250}`;
  const token = async (e: string) =>
    (await request(server).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: e, password: PASSWORD }).expect(200)).body
      .accessToken as string;
  const as = (t: string) => ({
    get: (url: string) => request(server).get(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    post: (url: string) => request(server).post(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    put: (url: string) => request(server).put(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    delete: (url: string) => request(server).delete(`${API}${url}`).set('Authorization', `Bearer ${t}`),
  });

  const serve = (uid: string, total: number, items: Line[], extra: Record<string, unknown> = {}) => {
    reply = { status: 200, body: ekasaBody(uid, total, items, extra) };
  };
  const importUid = (uid: string, extra: Record<string, unknown> = {}) =>
    as(adult).post('/receipts').send({ qrPayload: uid, accountId, ...extra });

  const balance = async () => (await as(adult).get(`/accounts/${accountId}`).expect(200)).body.balance as string;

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
      if (reply.throws) throw reply.throws;
      return new Response(reply.text ?? JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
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

    const acc = (name: string, currency: string) =>
      as(adult).post('/accounts').send({ name: `${name} ${RUN}`, type: 'BANK', currency, openingBalance: '100.00', openingDate: '2026-01-01' }).expect(201);
    accountId = (await acc('Card', 'EUR')).body.id;
    usdAccountId = (await acc('Dollar', 'USD')).body.id;

    // Seed mappings for Slice 1 test compatibility so they import as PROCESSED
    const defaultCat = await prisma.category.findFirst();
    const compatProd = await prisma.product.create({
      data: {
        name: 'Compat Test Product',
        categoryId: defaultCat?.id ?? null,
      },
    });

    const namesToMap = [
      'mlieko 1l',
      'chlieb 500g',
      'rohlík',
      'syr 200g',
      'mrkva',
      'tajný produkt',
      'a',
    ];

    for (const name of namesToMap) {
      await prisma.itemMapping.create({
        data: {
          normalizedName: name,
          productId: compatProd.id,
          source: 'MANUAL',
        },
      });
    }
  });

  beforeEach(async () => {
    calls = [];
    reply = {};
    // Rate limit off between tests, breaker closed.
    await redis.client.del('ekasa:slot', 'ekasa:rejections', 'ekasa:paused');
  });

  afterAll(async () => {
    const keys = await redis.client.keys('login:fail:*');
    if (keys.length) await redis.client.del(...keys);
    await redis.client.del('ekasa:slot', 'ekasa:rejections', 'ekasa:paused');
    await app.close();
  });

  describe('access', () => {
    it('requires a token and keeps CHILD out of everything except uploading', async () => {
      await request(server).get(`${API}/receipts`).expect(401);
      await as(child).get('/receipts').expect(403);
      await as(child).get(`/receipts/0192a000-0000-7000-8000-00000000ffff`).expect(403);
      await as(child).post(`/receipts/0192a000-0000-7000-8000-00000000ffff/reprocess`).expect(403);
      // A CHILD may upload, but never names an account (see receipt-upload.e2e-spec.ts).
      await as(child).post('/receipts').send({ qrPayload: newUid(), accountId }).expect(400);
    });
  });

  describe('validation', () => {
    it('rejects other QR codes without calling eKasa', async () => {
      const res = await importUid('AAAAAAAA-BBBBBBBB-CCCCCCCC-DDDDDDDD-EEEEEEEE:1:2:3.5').expect(400);
      expect(res.body.error).toBe('NOT_A_RECEIPT_QR');
      expect(calls).toHaveLength(0);
    });

    it('rejects unknown, archived and non-EUR accounts and unknown beneficiaries', async () => {
      const uid = newUid();
      await as(adult).post('/receipts').send({ qrPayload: uid, accountId: '0192a000-0000-7000-8000-00000000ffff' }).expect(404);
      await as(adult).post('/receipts').send({ qrPayload: uid, accountId: usdAccountId }).expect(400);
      await importUid(uid, { beneficiaryId: '0192a000-0000-7000-8000-00000000ffff' }).expect(400);
      expect(calls).toHaveLength(0);
    });

    it('rejects a malformed body', async () => {
      await as(adult).post('/receipts').send({ accountId }).expect(400);
      await as(adult).post('/receipts').send({ qrPayload: newUid(), accountId: 'nope' }).expect(400);
    });
  });

  describe('import', () => {
    it('creates one receipt, its items and exactly one EXPENSE transaction', async () => {
      const before = await balance();
      const uid = newUid();
      serve(uid, 5.9, [
        { name: 'Mlieko 1l       ', quantity: 2, price: 2.4 },
        { name: 'Chlieb 500g', quantity: 1, price: 3.5 },
      ]);
      const res = await importUid(uid).expect(201);

      expect(calls).toEqual([JSON.stringify({ receiptId: uid })]);
      expect(res.body.status).toBe('PROCESSED');
      expect(res.body.totalAmount).toBe('5.90');
      expect(res.body.occurredOn).toBe('2026-03-15');
      expect(res.body.issuedAt).toBe('2026-03-15T13:05:09.000Z');
      expect(res.body.reviewReasons).toEqual([]);
      expect(res.body.rawJson).toBeUndefined();
      expect(res.body.items).toHaveLength(2);
      expect(res.body.items[0]).toMatchObject({ rawName: 'Mlieko 1l', totalPrice: '2.40', unitPrice: '1.2000', normalizedUnit: 'L', normalizedUnitPrice: '1.2000' });
      expect(res.body.items[1]).toMatchObject({ normalizedUnit: 'KG', normalizedUnitPrice: '7.0000' });

      const tx = await prisma.transaction.findUniqueOrThrow({ where: { id: res.body.transactionId } });
      expect(tx.type).toBe('EXPENSE');
      expect(tx.amount.toFixed(2)).toBe('5.90');
      expect(tx.accountId).toBe(accountId);
      expect(tx.receiptId).toBe(res.body.id);
      expect(tx.occurredOn.toISOString().slice(0, 10)).toBe('2026-03-15');

      const edit = await request(server).put(`${API}/transactions/${tx.id}`).set('Authorization', `Bearer ${adult}`)
        .send({ accountId, amount: '2.00', currency: 'EUR', occurredOn: '2026-03-15', updatedAt: tx.updatedAt.toISOString() }).expect(409);
      expect(edit.body.error).toBe('RECEIPT_TRANSACTION');

      expect(await balance()).toBe((Number(before) - 5.9).toFixed(2));
    });

    it('stores the raw JSON, the merchant by company ID and the store address', async () => {
      const uid = newUid();
      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const res = await importUid(uid).expect(201);
      const row = await prisma.receipt.findUniqueOrThrow({ where: { id: res.body.id } });
      expect((row.rawJson as { receipt: { receiptId: string } }).receipt.receiptId).toBe(uid);

      const merchant = await prisma.merchant.findUniqueOrThrow({ where: { ico: '12345678' } });
      expect(merchant.name).toBe(`Test Shop ${RUN}`);
      const location = await prisma.merchantLocation.findFirstOrThrow({ where: { merchantId: merchant.id } });
      expect(location.municipality).toBe('Prešov');

      // A second receipt from the same shop reuses merchant and location.
      const uid2 = newUid();
      serve(uid2, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      await importUid(uid2).expect(201);
      expect(await prisma.merchant.count({ where: { ico: '12345678' } })).toBe(1);
      expect(await prisma.merchantLocation.count({ where: { merchantId: merchant.id } })).toBe(1);
    });

    it('keeps discount lines and the total check passes', async () => {
      const uid = newUid();
      serve(uid, 4.9, [
        { name: 'Syr 200g', quantity: 1, price: 5.9 },
        { name: 'CC Syr', itemType: 'Z', quantity: 1, price: -1 },
      ]);
      const res = await importUid(uid).expect(201);
      expect(res.body.status).toBe('PROCESSED');
      expect(res.body.items[1]).toMatchObject({ kind: 'DISCOUNT', totalPrice: '-1.00', normalizedUnit: null });
    });

    it('stores weighed goods with a fractional quantity as a price per kilogram', async () => {
      const uid = newUid();
      serve(uid, 3.67, [{ name: 'Mrkva', quantity: 0.412, price: 3.67 }]);
      const res = await importUid(uid).expect(201);
      expect(res.body.items[0]).toMatchObject({ quantity: '0.412', normalizedUnit: 'KG', normalizedUnitPrice: '8.9078' });
    });

    it('flags a total mismatch as NEEDS_REVIEW but still books the transaction', async () => {
      const uid = newUid();
      serve(uid, 10, [{ name: 'Mlieko 1l', quantity: 1, price: 2.4 }]);
      const res = await importUid(uid).expect(201);
      expect(res.body.status).toBe('NEEDS_REVIEW');
      expect(res.body.reviewReasons).toEqual(['TOTAL_MISMATCH']);
      expect(res.body.transactionId).not.toBeNull();
    });

    it('sets the beneficiary on the receipt and its transaction', async () => {
      const person = await prisma.person.create({ data: { name: `Kid ${RUN}` } });
      const uid = newUid();
      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const res = await importUid(uid, { beneficiaryId: person.id }).expect(201);
      expect(res.body.beneficiaryId).toBe(person.id);
      const tx = await prisma.transaction.findUniqueOrThrow({ where: { id: res.body.transactionId } });
      expect(tx.beneficiaryId).toBe(person.id);
    });

    it('writes audit entries without receipt contents', async () => {
      const uid = newUid();
      serve(uid, 1, [{ name: 'Tajný produkt', quantity: 1, price: 1 }]);
      const res = await importUid(uid).expect(201);
      const rows = await prisma.auditLog.findMany({ where: { entityId: { in: [res.body.id, res.body.transactionId] } } });
      expect(rows.map((r) => r.action).sort()).toEqual(['receipt.import', 'transaction.create']);
      const text = JSON.stringify(rows.map((r) => ({ action: r.action, before: r.before, after: r.after })));
      expect(text).not.toContain('Tajný produkt');
      expect(text).not.toContain('rawJson');
    });
  });

  describe('duplicates', () => {
    it('never creates a second transaction for the same receipt', async () => {
      const uid = newUid();
      serve(uid, 2, [{ name: 'Rohlík', quantity: 2, price: 2 }]);
      const first = await importUid(uid).expect(201);
      const before = await balance();

      const second = await importUid(uid.toLowerCase().replace('o-', 'O-')).expect(201);
      expect(second.body.status).toBe('DUPLICATE');
      expect(second.body.duplicateOfReceiptId).toBe(first.body.id);
      expect(second.body.transactionId).toBeNull();
      expect(calls).toHaveLength(1);
      expect(await balance()).toBe(before);
      expect(await prisma.transaction.count({ where: { receipt: { uid } } })).toBe(1);
    });

    it('books one expense for parallel imports while a foreign key references the account', async () => {
      const uid = newUid();
      serve(uid, 2, [{ name: 'Rohlík', quantity: 2, price: 2 }]);
      const results = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR KEY SHARE`;
        return Promise.all(Array.from({ length: 3 }, () => importUid(uid).timeout({ deadline: 7000 })));
      }, { timeout: 10_000 });
      for (const r of results) expect(r.status).toBe(201);
      const statuses = results.map((r) => r.body.status as string).sort();
      expect(statuses.filter((s) => s === 'DUPLICATE')).toHaveLength(2);
      expect(await prisma.transaction.count({ where: { receipt: { uid } } })).toBe(1);
      expect(calls).toHaveLength(1);
    }, 15_000);
  });

  describe('failures', () => {
    it.each([
      ['not found', { status: 200, body: { returnValue: 1 } }, 'FS_NOT_FOUND'],
      ['HTTP 404', { status: 404, text: '' }, 'FS_NOT_FOUND'],
      ['server error', { status: 503, text: '' }, 'FS_UNAVAILABLE'],
      ['timeout', { throws: Object.assign(new Error('x'), { name: 'TimeoutError' }) }, 'FS_TIMEOUT'],
      ['network error', { throws: new Error('x') }, 'FS_UNAVAILABLE'],
      ['not JSON', { status: 200, text: '<html>blocked</html>' }, 'JSON_PARSE_ERROR'],
      ['wrong shape', { status: 200, body: { returnValue: 0, receipt: { receiptId: 'x' } } }, 'JSON_PARSE_ERROR'],
    ] as [string, Reply, string][])('%s becomes a FAILED receipt without a transaction', async (_name, r, reason) => {
      const uid = newUid();
      reply = r;
      const res = await importUid(uid).expect(201);
      expect(res.body.status).toBe('FAILED');
      expect(res.body.failureReason).toBe(reason);
      expect(res.body.transactionId).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain('blocked');
    });

    it('answers with the receipt of a different identifier as JSON_PARSE_ERROR', async () => {
      const uid = newUid();
      serve(newUid(), 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const res = await importUid(uid).expect(201);
      expect(res.body.failureReason).toBe('JSON_PARSE_ERROR');
    });

    it('retries a FAILED receipt on the same row through reprocess', async () => {
      const uid = newUid();
      reply = { status: 503, text: '' };
      const failed = await importUid(uid).expect(201);
      expect(failed.body.status).toBe('FAILED');

      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const ok = await as(adult).post(`/receipts/${failed.body.id}/reprocess`).expect(200);
      expect(ok.body.id).toBe(failed.body.id);
      expect(ok.body.status).toBe('PROCESSED');
      expect(await prisma.transaction.count({ where: { receipt: { uid } } })).toBe(1);
    });

    it('imports a FAILED receipt again through POST /receipts without a new row', async () => {
      const uid = newUid();
      reply = { status: 503, text: '' };
      const failed = await importUid(uid).expect(201);
      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const ok = await importUid(uid).expect(201);
      expect(ok.body.id).toBe(failed.body.id);
      expect(await prisma.receipt.count({ where: { uid } })).toBe(1);
    });

    it('reprocessing a NEEDS_REVIEW receipt updates its transaction and never adds one', async () => {
      const uid = newUid();
      serve(uid, 10, [{ name: 'Mlieko 1l', quantity: 1, price: 2.4 }]);
      const first = await importUid(uid).expect(201);
      const again = await as(adult).post(`/receipts/${first.body.id}/reprocess`).expect(200);
      expect(again.body.transactionId).toBe(first.body.transactionId);
      expect(again.body.items).toHaveLength(1);
      expect(calls).toHaveLength(1);
      expect(await prisma.transaction.count({ where: { receipt: { uid } } })).toBe(1);
    });

    it('does not reprocess a PROCESSED receipt', async () => {
      const uid = newUid();
      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const ok = await importUid(uid).expect(201);
      await as(adult).post(`/receipts/${ok.body.id}/reprocess`).expect(409);
    });
  });

  describe('events and tags on receipts and transactions', () => {
    it('totals explicit assignments in EUR and keeps them when the same receipt is retried', async () => {
      const client = as(adult);
      const { body: tag } = await client.post('/tags').send({ name: 'Holiday' }).expect(201);
      const { body: event } = await client.post('/events').send({
        name: 'Holiday spending', startDate: '2026-03-10', endDate: '2026-03-17', budget: '1,25', tagIds: [tag.id],
      }).expect(201);
      const payment = { accountId, currency: 'USD', amount: '12.00', accountAmount: '10.25', occurredOn: '2026-03-15' };
      const { body: unassigned } = await client.post('/transactions/expense').send(payment).expect(201);
      expect(unassigned.eventId).toBeNull();
      const { body: expense } = await client.post('/transactions/expense').send({ ...payment, eventId: event.id, tagIds: [tag.id] }).expect(201);
      const { body: income } = await client.post('/transactions/income').send({ ...payment, eventId: event.id }).expect(201);

      const uid = newUid();
      const lines = [
        { name: 'Trip ticket', quantity: 1, price: 2.13 },
        { name: 'Ticket discount', itemType: 'Z', quantity: 1, price: -0.05 },
        { name: 'Other purchase', quantity: 1, price: 1 },
      ];
      serve(uid, 3.08, lines);
      const { body: receipt } = await importUid(uid).expect(201);
      expect(receipt.status).toBe('NEEDS_REVIEW');
      expect(receipt.items.map((item: { eventId: string | null }) => item.eventId)).toEqual([null, null, null]);

      const [ticket, discount, other] = receipt.items as { id: string }[];
      await client.put(`/receipt-items/${ticket.id}`).send({ eventId: event.id, tagIds: [tag.id] }).expect(200);
      await client.put(`/receipt-items/${discount.id}`).send({ eventId: event.id, tagIds: [tag.id] }).expect(200);
      const { body: booked } = await client.get(`/transactions/${receipt.transactionId}`).expect(200);
      await client.put(`/transactions/${booked.id}`).send({ ...payment, eventId: event.id, updatedAt: booked.updatedAt }).expect(409);
      const assignmentPath = `/tags/assignments/TRANSACTION/${booked.id}`;
      const { body: tagged } = await client.put(assignmentPath).send({ tagIds: [tag.id], updatedAt: booked.updatedAt }).expect(200);
      expect(tagged.tags).toEqual([{ id: tag.id, name: 'Holiday' }]);
      await client.put(assignmentPath).send({ tagIds: [], updatedAt: booked.updatedAt }).expect(409);

      const { body: totals } = await client.get(`/events/${event.id}`).expect(200);
      expect(totals).toMatchObject({ budget: '1.25', spentAmount: '12.33', tags: [{ id: tag.id, name: 'Holiday' }] });
      expect(totals.receiptItems.map((item: { id: string }) => item.id)).toEqual([ticket.id, discount.id]);
      expect(totals.transactions).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: expense.id }), expect.objectContaining({ id: income.id }),
      ]));
      expect(totals.transactions).toHaveLength(2);
      const { body: events } = await client.get('/events').expect(200);
      expect(events).toContainEqual(expect.objectContaining({ id: event.id, spentAmount: totals.spentAmount }));

      const { body: retried } = await client.post(`/receipts/${receipt.id}/reprocess`).expect(200);
      expect(retried.transactionId).toBe(booked.id);
      expect(retried.items[0]).toMatchObject({ id: ticket.id, eventId: event.id, tags: [{ id: tag.id, name: 'Holiday' }] });

      // A changed line gets a new identity. Its prior label cannot follow different evidence.
      await client.put(`/receipt-items/${other.id}`).send({ tagIds: [tag.id] }).expect(200);
      await prisma.receipt.update({ where: { id: receipt.id }, data: {
        rawJson: ekasaBody(uid, 3.08, [lines[0], lines[1], { ...lines[2], name: 'Changed purchase' }]),
      } });
      const { body: changed } = await client.post(`/receipts/${receipt.id}/reprocess`).expect(200);
      expect(changed.items[2]).toMatchObject({ rawName: 'Changed purchase', tags: [] });
      expect(changed.items[2].id).not.toBe(other.id);
      expect(await prisma.tagAssignment.count({ where: { entityId: other.id } })).toBe(0);

      await client.delete(`/transactions/${expense.id}`).expect(204);
      expect((await client.get(`/events/${event.id}`).expect(200)).body.spentAmount).toBe('2.08');
      await client.delete(`/events/${event.id}`).expect(204);
      await client.get(`/events/${event.id}`).expect(404);
      expect((await client.get(`/receipts/${receipt.id}`).expect(200)).body.items[0].eventId).toBeNull();
      await client.put(`/receipt-items/${ticket.id}`).send({ eventId: event.id }).expect(404);
      const latest = await client.get(`/transactions/${booked.id}`).expect(200);
      await client.put(assignmentPath).send({ tagIds: [], updatedAt: latest.body.updatedAt }).expect(200);
      expect((await client.get(`/transactions/${booked.id}`).expect(200)).body.tags).toEqual([]);
    });

    it('rejects concurrent case-insensitive duplicates and rolls back invalid assignment writes', async () => {
      const client = as(adult);
      await as(child).get('/events').expect(403);
      await as(child).post('/tags').send({ name: 'Blocked' }).expect(403);
      const creates = await Promise.all(['Gift', 'gIFT'].map((name) => client.post('/tags').send({ name })));
      expect(creates.map((result) => result.status).sort((a, b) => a - b)).toEqual([201, 409]);
      const saved = creates.find((result) => result.status === 201)!;
      expect(creates.find((result) => result.status === 409)?.body.error).toBe('TAG_ALREADY_EXISTS');
      const { body: second } = await client.post('/tags').send({ name: 'Another label' }).expect(201);
      await client.put(`/tags/${second.id}`).send({ name: 'GIFT', updatedAt: second.updatedAt }).expect(409);
      await client.post('/events').send({ name: 'Invalid date', startDate: '2026-02-30' }).expect(400);
      const { body: event } = await client.post('/events').send({ name: 'Original', tagIds: [saved.body.id] }).expect(201);
      await client.put(`/events/${event.id}`).send({
        name: 'Should roll back', budget: '1', tagIds: [randomUUID()], updatedAt: event.updatedAt,
      }).expect(404);
      const { body: unchanged } = await client.get(`/events/${event.id}`).expect(200);
      expect(unchanged).toMatchObject({ name: 'Original', budget: null, updatedAt: event.updatedAt, tags: event.tags });
      expect(await prisma.auditLog.count({ where: { entityId: event.id, action: 'event.update' } })).toBe(0);
      await client.delete(`/tags/${saved.body.id}`).expect(204);
      expect((await client.get(`/events/${event.id}`).expect(200)).body.tags).toEqual([]);
      await client.post('/tags').send({ name: 'Gift' }).expect(201);
    });
  });

  describe('rate limit and circuit breaker', () => {
    it('opens after three firewall rejections and stops sending requests', async () => {
      reply = { status: 499, text: 'Request Rejected' };
      for (let i = 0; i < 3; i++) {
        const res = await importUid(newUid()).expect(201);
        expect(res.body.failureReason).toBe('FS_BLOCKED');
        await redis.client.del('ekasa:slot');
      }
      expect(calls).toHaveLength(3);

      const blocked = await importUid(newUid()).expect(201);
      expect(blocked.body.failureReason).toBe('FS_BLOCKED');
      expect(calls).toHaveLength(3);
      expect(await redis.client.exists('ekasa:paused')).toBe(1);
    });

    it('spaces requests by the configured interval', async () => {
      const started = Date.now();
      serve(newUid(), 1, [{ name: 'A', quantity: 1, price: 1 }]);
      await importUid(newUid()).expect(201);
      await importUid(newUid()).expect(201);
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    });
  });

  describe('reading', () => {
    it('lists, filters and gets receipts', async () => {
      const uid = newUid();
      serve(uid, 1, [{ name: 'Rohlík', quantity: 1, price: 1 }]);
      const created = await importUid(uid).expect(201);

      const list = await as(adult).get('/receipts?status=PROCESSED&pageSize=100').expect(200);
      expect(list.body.items.some((r: { id: string }) => r.id === created.body.id)).toBe(true);
      expect(list.body.items[0].items).toBeUndefined();
      expect(list.body.items[0].rawJson).toBeUndefined();

      const matching = await as(adult).get('/receipts?status=PROCESSED&merchant=test+shop&from=2026-03-15&to=2026-03-15&pageSize=1').expect(200);
      expect(matching.body.items).toEqual([
        expect.objectContaining({ id: created.body.id, merchantName: `Test Shop ${RUN}` }),
      ]);
      expect(matching.body.total).toBeGreaterThanOrEqual(1);

      for (const query of [
        'merchant=nonexistent',
        'merchant=Test+Shop&from=2026-03-16',
        'merchant=Test+Shop&to=2026-03-14',
      ]) {
        const excluded = await as(adult).get(`/receipts?${query}`).expect(200);
        expect(excluded.body.total).toBe(0);
      }
      await as(adult).get('/receipts?from=2026-02-30').expect(400);

      const one = await as(adult).get(`/receipts/${created.body.id}`).expect(200);
      expect(one.body.items).toHaveLength(1);
      expect(one.body).toMatchObject({
        merchantName: `Test Shop ${RUN}`,
        location: { street: 'Obchodná', number: '5/2', municipality: 'Prešov', postalCode: '08001' },
      });
      expect(one.body.rawJson).toBeUndefined();
      await as(adult).get('/receipts/0192a000-0000-7000-8000-00000000ffff').expect(404);
      await as(adult).get('/receipts?status=BOGUS').expect(400);
    });

    it('filters unbooked receipts and exposes transaction source and receiptStatus', async () => {
      const bookedUid = newUid();
      serve(bookedUid, 4.5, [{ name: 'Unmapped snack', quantity: 1, price: 4.5 }]);
      const booked = await importUid(bookedUid).expect(201);
      expect(booked.body.status).toBe('NEEDS_REVIEW');
      expect(booked.body.transactionId).toBeTruthy();

      const childUid = newUid();
      serve(childUid, 2.0, [{ name: 'Rohlík', quantity: 1, price: 2.0 }]);
      const unbooked = await as(child).post('/receipts').send({ qrPayload: childUid }).expect(201);

      const manual = await as(adult)
        .post('/transactions/expense')
        .send({ accountId, amount: '9.99', currency: 'EUR', occurredOn: '2026-03-15', description: `Manual ${RUN}` })
        .expect(201);

      const unbookedList = await as(adult).get('/receipts?unbooked=true&pageSize=100').expect(200);
      expect(unbookedList.body.items.every((r: { transactionId: string | null }) => r.transactionId === null)).toBe(true);
      expect(unbookedList.body.items.some((r: { id: string }) => r.id === unbooked.body.id)).toBe(true);
      expect(unbookedList.body.items.some((r: { id: string }) => r.id === booked.body.id)).toBe(false);

      const bookedList = await as(adult).get('/receipts?unbooked=false&pageSize=100').expect(200);
      expect(bookedList.body.items.every((r: { transactionId: string | null }) => r.transactionId !== null)).toBe(true);
      expect(bookedList.body.items.some((r: { id: string }) => r.id === booked.body.id)).toBe(true);
      expect(bookedList.body.items.some((r: { id: string }) => r.id === unbooked.body.id)).toBe(false);

      const receiptTxs = await as(adult).get('/transactions?source=RECEIPT&pageSize=100').expect(200);
      expect(receiptTxs.body.items.every((tx: { receiptId: string | null }) => tx.receiptId !== null)).toBe(true);
      expect(receiptTxs.body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: booked.body.transactionId, receiptId: booked.body.id, receiptStatus: 'NEEDS_REVIEW' }),
        ]),
      );
      expect(receiptTxs.body.items.some((tx: { id: string }) => tx.id === manual.body.id)).toBe(false);

      const manualTxs = await as(adult).get('/transactions?source=MANUAL&pageSize=100').expect(200);
      expect(
        manualTxs.body.items.every(
          (tx: { receiptId?: string | null; receiptStatus?: string | null }) =>
            (tx.receiptId ?? null) === null && (tx.receiptStatus ?? null) === null,
        ),
      ).toBe(true);
      expect(manualTxs.body.items.some((tx: { id: string }) => tx.id === manual.body.id)).toBe(true);
      expect(manualTxs.body.items.some((tx: { id: string }) => tx.id === booked.body.transactionId)).toBe(false);

      await as(adult).get('/transactions?source=BOGUS').expect(400);
      await as(adult).get('/receipts?unbooked=maybe').expect(400);
    });
  });
});
