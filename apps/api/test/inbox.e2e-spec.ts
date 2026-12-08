import { randomUUID } from 'node:crypto';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, describe, expect, it, beforeAll } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';

const RUN = `p4${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;
const API = '/api/v1';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(32, '0');
let uidCounter = Date.now() % 1_000_000_000;
const newUid = () => `O-${hex(++uidCounter)}`;

let ipCounter = 0;
const nextIp = () => `10.${(ipCounter++ % 200) + 20}.${Date.now() % 250}.${(ipCounter * 11) % 250}`;

describe('MONET Inbox System (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let ekasa: EkasaClient;
  let adult: string;
  let admin: string;
  let child: string;
  let accountId: string;

  const token = async (e: string) =>
    (await request(server).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: e, password: PASSWORD }).expect(200)).body
      .accessToken as string;

  const as = (t: string) => ({
    get: (url: string) => request(server).get(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    post: (url: string) => request(server).post(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    put: (url: string) => request(server).put(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    delete: (url: string) => request(server).delete(`${API}${url}`).set('Authorization', `Bearer ${t}`),
  });

  const merchantInfo = { ico: '78451236', name: 'Inbox market' };
  const serve = (uid: string, name: string, price: number, options: { day?: number; total?: number } = {}) => {
    ekasa.fetchFn = () => Promise.resolve(new Response(JSON.stringify({
      returnValue: 0,
      receipt: {
        receiptId: uid,
        ico: merchantInfo.ico,
        issueDate: `${String(options.day ?? 20).padStart(2, '0')}.04.2026 14:00:00`,
        totalPrice: options.total ?? price,
        type: 'PD',
        items: [{ itemType: 'K', name, quantity: 1, price }],
        organization: merchantInfo,
      },
    })));
  };
  const importReceipt = async (name: string, price: number, options: { day?: number; total?: number; withoutAccount?: boolean } = {}) => {
    const qrPayload = newUid();
    serve(qrPayload, name, price, options);
    const { body } = await as(options.withoutAccount ? child : adult).post('/receipts')
      .send({ qrPayload, ...(options.withoutAccount ? {} : { accountId }) }).expect(201);
    if (options.withoutAccount) {
      const receipt = await as(adult).get(`/receipts/${body.id}`).expect(200);
      return { ...receipt.body, qrPayload };
    }
    return { ...body, qrPayload };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    (app as unknown as { set(k: string, v: unknown): void }).set('trust proxy', true);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    ekasa = app.get(EkasaClient);

    const passwordHash = await hashPassword(PASSWORD);
    await prisma.user.createMany({
      data: [
        { email: email('adult'), passwordHash, role: 'ADULT' },
        { email: email('admin'), passwordHash, role: 'ADMIN' },
        { email: email('child'), passwordHash, role: 'CHILD' },
      ],
    });
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
    await prisma.person.create({ data: { name: `Account owner ${RUN}`, userId: owner.id } });
    adult = await token(email('adult'));
    admin = await token(email('admin'));
    child = await token(email('child'));

    const acc = await as(adult)
      .post('/accounts')
      .send({ name: `Card ${RUN}`, type: 'BANK', currency: 'EUR', openingBalance: '100.00', openingDate: '2026-01-01' })
      .expect(201);
    accountId = acc.body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('Permissions', () => {
    it('blocks CHILD, allows ADULT/ADMIN', async () => {
      await as(child).get('/inbox').expect(403);
      await as(child).post('/inbox/bulk-resolve').send({ ids: [randomUUID()] }).expect(403);
      await as(adult).get('/inbox').expect(200);
      await as(admin).get('/inbox').expect(200);
    });
  });

  describe('Automatic Generation on Import & Reprocess resolving', () => {
    it('creates FAILED_IMPORT inbox item when import fails, and resolves it upon reprocess', async () => {
      const uid = newUid();
      ekasa.fetchFn = (async () => {
        return new Response(JSON.stringify({}), { status: 503 }); // eKasa down
      }) as any;

      // Import should fail
      const failed = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      expect(failed.body.status).toBe('FAILED');

      // Verify FAILED_IMPORT inbox item was automatically generated
      const inboxList = await as(adult).get('/inbox?type=FAILED_IMPORT').expect(200);
      const inboxItem = inboxList.body.items.find((i: any) => i.entityId === failed.body.id);
      expect(inboxItem).toBeDefined();
      expect(inboxItem.status).toBe('OPEN');

      await as(adult).post(`/inbox/${inboxItem.id}/resolve`).expect(409);
      expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: inboxItem.id } })).toMatchObject({ status: 'OPEN' });

      // Now mock success for eKasa on reprocess
      ekasa.fetchFn = (async () => {
        return new Response(JSON.stringify({
          returnValue: 0,
          receipt: {
            receiptId: uid,
            ico: '11223344',
            issueDate: '15.03.2026 14:05:09',
            totalPrice: 1.50,
            type: 'PD',
            cashRegisterCode: '88800000000000001',
            items: [
              { itemType: 'K', vatRate: 10, name: 'BREAD', quantity: 1, price: 1.50 }
            ],
            organization: { ico: '11223344', name: 'Baker', streetName: 'Main', propertyRegistrationNumber: '1', municipality: 'Prešov', postalCode: '08001' },
          }
        }), { status: 200 });
      }) as any;

      // Resolve FAILED_IMPORT by reprocessing
      const resolvedInbox = await as(adult).post(`/inbox/${inboxItem.id}/resolve`).expect(200);
      expect(resolvedInbox.body.status).toBe('RESOLVED');

      // Receipt should now be successful
      const receipt = await as(adult).get(`/receipts/${failed.body.id}`).expect(200);
      // In this case, BREAD is unmapped, which triggers UNKNOWN_PRODUCT inbox item and therefore status = NEEDS_REVIEW!
      expect(receipt.body.status).toBe('NEEDS_REVIEW');
    });
  });

  it('maps normalized names across open lines and creates a variant in the same decision', async () => {
    const first = await importReceipt('OAT   MILK', 1);
    const second = await importReceipt('oat milk', 1.10);
    const third = await importReceipt('Oat Milk', 1.20);
    const lookup = (entityId: string) => prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId } } });
    const firstDecision = await lookup(first.items[0].id);
    const lastDecision = await lookup(third.items[0].id);
    await as(adult).post(`/inbox/${lastDecision.id}/dismiss`).expect(200);

    await as(adult).post(`/inbox/${firstDecision.id}/resolve`).send({
      newProduct: { name: 'Oat milk' }, newVariant: { name: '1 L', sizeAmount: '1,000', sizeUnit: 'L' },
    }).expect(200);

    const secondLine = await prisma.receiptItem.findUniqueOrThrow({ where: { id: second.items[0].id }, include: { product: true, productVariant: true } });
    expect(secondLine).toMatchObject({ mappingSource: 'MANUAL', product: { name: 'Oat milk' }, productVariant: { name: '1 L' } });
    expect(await lookup(secondLine.id)).toMatchObject({ status: 'RESOLVED' });
    expect(await prisma.receipt.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ status: 'PROCESSED' });
    expect(await prisma.receiptItem.findUniqueOrThrow({ where: { id: third.items[0].id } })).toMatchObject({ productId: null });
  });

  it('books an accountless receipt exactly once when an adult picks an account', async () => {
    const receipt = await importReceipt('Accountless lunch', 14.25, { withoutAccount: true });
    expect(receipt).toMatchObject({ accountId: null, transactionId: null, status: 'NEEDS_REVIEW' });
    expect(await prisma.transaction.count({ where: { receiptId: receipt.id } })).toBe(0);
    const account = await prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'ACCOUNT_REQUIRED', entityId: receipt.id } } });
    const product = await prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId: receipt.items[0].id } } });

    await as(adult).post(`/inbox/${account.id}/dismiss`).expect(400);
    await as(adult).post(`/inbox/${product.id}/dismiss`).expect(200);
    const pending = await as(adult).get(`/receipts/${receipt.id}`).expect(200);
    expect(pending.body.status).toBe('NEEDS_REVIEW');
    const apply = () => as(adult).post(`/inbox/${account.id}/resolve`).send({ accountId });
    const attempts = await Promise.all([apply(), apply()]);
    expect(attempts.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);

    const booked = await as(adult).get(`/receipts/${receipt.id}`).expect(200);
    expect(booked.body).toMatchObject({ accountId, transactionId: expect.any(String), status: 'PROCESSED' });
    expect(await prisma.transaction.count({ where: { receiptId: receipt.id } })).toBe(1);
    const transaction = await prisma.transaction.findUniqueOrThrow({ where: { id: booked.body.transactionId } });
    expect(transaction.amount.toFixed(2)).toBe('14.25');
    expect(await prisma.auditLog.count({ where: { entityId: transaction.id, action: 'transaction.create' } })).toBe(1);
  });

  it('confirms a duplicate without booking it and can explicitly keep a separate receipt', async () => {
    const existing = await prisma.inboxItem.count({ where: { type: 'POSSIBLE_DUPLICATE', status: 'OPEN' } });
    const original = await importReceipt('Duplicate receipt item', 3.40);
    const duplicate = () => as(adult).post('/receipts').send({ qrPayload: original.qrPayload, accountId }).expect(201);
    const first = (await duplicate()).body;
    const second = (await duplicate()).body;
    const lookup = (entityId: string) => prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'POSSIBLE_DUPLICATE', entityId } } });
    const firstItem = await lookup(first.id);
    const secondItem = await lookup(second.id);
    expect(firstItem.payload).toEqual({ originalReceiptId: original.id });
    const page = await as(adult).get('/inbox?type=POSSIBLE_DUPLICATE&pageSize=1').expect(200);
    expect(page.body).toMatchObject({ total: existing + 2, counts: { POSSIBLE_DUPLICATE: existing + 2 }, items: [{ context: {
      originalReceiptId: original.id, merchantName: merchantInfo.name, totalAmount: '3.40',
    } }] });

    await as(adult).post(`/inbox/${firstItem.id}/resolve`).send({ duplicateDecision: 'CONFIRM' }).expect(200);
    expect(await prisma.transaction.count({ where: { receiptId: first.id } })).toBe(0);
    await as(adult).post(`/inbox/${secondItem.id}/resolve`).send({ duplicateDecision: 'KEEP_BOTH' }).expect(200);
    const separate = await as(adult).get(`/receipts/${second.id}`).expect(200);
    expect(separate.body).toMatchObject({ duplicateOfReceiptId: null, status: 'NEEDS_REVIEW', transactionId: expect.any(String) });
    const later = (await duplicate()).body;
    expect(later).toMatchObject({ status: 'DUPLICATE', duplicateOfReceiptId: original.id, transactionId: null });
    expect(await prisma.transaction.count({ where: { receipt: { uid: original.qrPayload } } })).toBe(2);
  });

  it('corrects a total mismatch without changing the printed amount or losing the decision on retry', async () => {
    const receipt = await importReceipt('Correctable amount', 1.30, { total: 3.20 });
    const lineId = receipt.items[0].id;
    const item = await prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'RECEIPT_TOTAL_MISMATCH', entityId: receipt.id } } });
    const decide = (totalPrice: string) => as(adult).post(`/inbox/${item.id}/resolve`).send({ corrections: [{ itemId: lineId, totalPrice }] });
    await decide('3.19').expect(400);
    expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ status: 'OPEN' });
    await decide('3,20').expect(200);
    const again = await as(adult).post(`/receipts/${receipt.id}/reprocess`).expect(200);
    expect(again.body).toMatchObject({ transactionId: receipt.transactionId, reviewReasons: [], items: [
      { id: lineId, totalPrice: '1.30', reviewedTotalPrice: '3.20' },
    ] });
  });

  it('uses the configured median and raises price warnings during import and mapping', async () => {
    await as(adult).get('/settings/price-warnings').expect(403);
    const defaults = await as(admin).get('/settings/price-warnings').expect(200);
    expect(defaults.body).toMatchObject({ thresholdPercent: 30, historySize: 10 });
    await as(admin).put('/settings/price-warnings').send({ thresholdPercent: 25, historySize: 3, updatedAt: defaults.body.updatedAt }).expect(200);
    const product = await prisma.product.create({ data: { name: 'Median coffee', defaultUnit: 'PIECE' } });
    await as(adult).post('/item-mappings').send({ normalizedName: 'Median coffee', productId: product.id, source: 'MANUAL' }).expect(201);
    const warning = (entityId: string) => prisma.inboxItem.findUnique({ where: { type_entityId: { type: 'PRICE_WARNING', entityId } } });

    await importReceipt('Median coffee', 2, { day: 1 });
    await importReceipt('Median coffee', 2, { day: 2 });
    const early = await importReceipt('Median coffee', 4, { day: 3 });
    expect(await warning(early.items[0].id)).toBeNull();
    const boundary = await importReceipt('Median coffee', 2.50, { day: 4 });
    expect(await warning(boundary.items[0].id)).toBeNull();
    const high = await importReceipt('Median coffee', 3.50, { day: 5 });
    const alert = await warning(high.items[0].id);
    expect(alert?.payload).toMatchObject({ unit: 'PIECE', unitPrice: '3.5000', medianUnitPrice: '2.5000', purchaseCount: 3 });
    expect(high.status).toBe('NEEDS_REVIEW');
    await as(adult).post(`/inbox/${alert?.id}/resolve`).expect(200);
    const updated = await as(adult).get(`/receipts/${high.id}`).expect(200);
    expect(updated.body.status).toBe('PROCESSED');

    const low = await importReceipt('Coffee under a new receipt name', 1, { day: 6 });
    const line = low.items[0].id;
    await as(adult).put(`/receipt-items/${line}`).send({ productId: product.id }).expect(200);
    expect((await warning(line))?.payload).toMatchObject({ unitPrice: '1.0000', medianUnitPrice: '3.5000' });
  }, 15_000);

  it('accepts high-confidence suggestions, keeps lower ones open and records manual edits separately', async () => {
    const first = await importReceipt('AI suggested jam', 2.4);
    const second = await importReceipt('AI suggested honey', 3);
    const third = await importReceipt('AI suggested relish', 1);
    const product = await prisma.product.create({ data: { name: 'Suggested jam' } });
    const add = (entityId: string, confidence: number) => prisma.inboxItem.create({ data: {
      entityId, entityType: 'RECEIPT_ITEM', type: 'AI_SUGGESTION', payload: { productId: product.id, confidence },
    } });
    const high = await add(first.items[0].id, 0.95);
    const low = await add(second.items[0].id, 0.5);
    const rejected = await add(third.items[0].id, 0.4);
    const bulk = await as(adult).post('/inbox/bulk-resolve').send({ minimumConfidence: 0.9 }).expect(201);
    expect(bulk.body).toMatchObject([{ id: high.id, success: true }]);
    expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: low.id } })).toMatchObject({ status: 'OPEN' });
    await as(adult).post(`/inbox/${low.id}/resolve`).send({ newProduct: { name: 'Correct honey' } }).expect(200);
    await as(adult).post(`/inbox/${rejected.id}/dismiss`).expect(200);
    const mappings = await prisma.itemMapping.findMany({ where: { normalizedName: { in: ['ai suggested jam', 'ai suggested honey', 'ai suggested relish'] } }, orderBy: { normalizedName: 'asc' } });
    expect(mappings.map(({ source }) => source)).toEqual(['MANUAL', 'AI']);
    const repeat = await as(adult).post('/inbox/bulk-resolve').send({ minimumConfidence: 0 }).expect(201);
    expect(repeat.body).toEqual([]);
  });

  describe('UNKNOWN_PRODUCT & UNKNOWN_CATEGORY', () => {
    it('manages unmapped products and uncategorized products', async () => {
      const merchant = await prisma.merchant.create({
        data: { name: `Sainsburys ${RUN}`, ico: `8888${Date.now() % 10000}` },
      });

      const uid = newUid();
      ekasa.fetchFn = (async () => {
        return new Response(JSON.stringify({
          returnValue: 0,
          receipt: {
            receiptId: uid,
            ico: merchant.ico,
            issueDate: '15.03.2026 14:05:09',
            totalPrice: 2.00,
            type: 'PD',
            cashRegisterCode: '88800000000000001',
            items: [
              { itemType: 'K', vatRate: 10, name: 'FRUIT CUP', quantity: 1, price: 2.00 }
            ],
            organization: { ico: merchant.ico, name: merchant.name, streetName: 'Main', propertyRegistrationNumber: '1', municipality: 'Prešov', postalCode: '08001' },
          }
        }), { status: 200 });
      }) as any;

      // Import unmapped item
      const res = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      expect(res.body.status).toBe('NEEDS_REVIEW');

      // Check UNKNOWN_PRODUCT inbox item
      const inboxList = await as(adult).get('/inbox?type=UNKNOWN_PRODUCT').expect(200);
      const inboxItem = inboxList.body.items.find((i: any) => i.entityId === res.body.items[0].id);
      expect(inboxItem).toBeDefined();

      // Create a product with no category to map it to
      const product = await as(adult).post('/products').send({ name: 'Fruit Cup' }).expect(201);

      // Resolve unmapped product inbox item
      const resolved = await as(adult)
        .post(`/inbox/${inboxItem.id}/resolve`)
        .send({ productId: product.body.id })
        .expect(200);
      expect(resolved.body.status).toBe('RESOLVED');

      // Because the product has NO category, it should automatically trigger UNKNOWN_CATEGORY inbox item!
      const inboxList2 = await as(adult).get('/inbox?type=UNKNOWN_CATEGORY').expect(200);
      const catInboxItem = inboxList2.body.items.find((i: any) => i.entityId === product.body.id);
      expect(catInboxItem).toBeDefined();

      // Resolve UNKNOWN_CATEGORY by setting category
      const categories = await as(adult).get('/categories').expect(200);
      const categoryId = categories.body[0].id;

      const resolvedCat = await as(adult)
        .post(`/inbox/${catInboxItem.id}/resolve`)
        .send({ categoryId })
        .expect(200);
      expect(resolvedCat.body.status).toBe('RESOLVED');

      // Check parent receipt status (no open items left, so should become PROCESSED!)
      const receipt = await as(adult).get(`/receipts/${res.body.id}`).expect(200);
      expect(receipt.body.status).toBe('PROCESSED');
    });
  });

  describe('Dismissing and Bulk Resolve', () => {
    it('allows dismissing and bulk resolving', async () => {
      // Manually create two open inbox items
      const item1 = await prisma.inboxItem.create({
        data: {
          type: 'PRICE_WARNING',
          status: 'OPEN',
          entityType: 'RECEIPT',
          entityId: '0192a000-0000-7000-8000-000000000001',
        },
      });
      const item2 = await prisma.inboxItem.create({
        data: {
          type: 'POSSIBLE_DUPLICATE',
          status: 'OPEN',
          entityType: 'RECEIPT',
          entityId: '0192a000-0000-7000-8000-000000000002',
        },
      });

      // Dismiss item1
      const dismissed = await as(adult).post(`/inbox/${item1.id}/dismiss`).expect(200);
      expect(dismissed.body.status).toBe('DISMISSED');

      // Bulk resolve item2
      const bulk = await as(adult)
        .post('/inbox/bulk-resolve')
        .send({ ids: [item2.id] })
        .expect(201);
      expect(bulk.body).toHaveLength(1);
      expect(bulk.body[0].success).toBe(true);

      const checkItem2 = await as(adult).get(`/inbox/${item2.id}`).expect(200);
      expect(checkItem2.body.status).toBe('RESOLVED');
    });

    it('returns one result per submitted decision and rolls back failures', async () => {
      const receipt = await importReceipt('Bulk product choice', 2);
      const item = await prisma.inboxItem.findUniqueOrThrow({ where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId: receipt.items[0].id } } });
      const missing = randomUUID();
      const response = await as(adult).post('/inbox/bulk-resolve').send({ decisions: [
        { id: missing }, { id: item.id, newProduct: { name: 'Bulk mapping target' } },
      ] }).expect(201);
      expect(response.body).toMatchObject([{ id: missing, success: false }, { id: item.id, success: true }]);
      await as(adult).post('/inbox/bulk-resolve').send({ ids: [item.id], minimumConfidence: 0.9 }).expect(400);
    });

    it('filters by bucket ALERTS vs PRODUCTS, exposes line context, supports bulk-dismiss, and lists recent item mappings', async () => {
      const receipt = await importReceipt('Bucket & Dismiss Shop', 2, { withoutAccount: true });
      const alertItem = await prisma.inboxItem.findUniqueOrThrow({
        where: { type_entityId: { type: 'ACCOUNT_REQUIRED', entityId: receipt.id } },
      });
      const productItem = await prisma.inboxItem.findUniqueOrThrow({
        where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId: receipt.items[0].id } },
      });

      const alertsRes = await as(adult).get('/inbox?bucket=ALERTS').expect(200);
      expect(alertsRes.body.items.some((entry: { id: string }) => entry.id === alertItem.id)).toBe(true);
      expect(alertsRes.body.items.some((entry: { id: string }) => entry.id === productItem.id)).toBe(false);

      const productsRes = await as(adult).get('/inbox?bucket=PRODUCTS').expect(200);
      const loadedProduct = productsRes.body.items.find((entry: { id: string }) => entry.id === productItem.id);
      expect(loadedProduct).toBeDefined();
      expect(loadedProduct.context.normalizedGroupKey).toBeTruthy();

      const cat = await prisma.category.create({ data: { nameSk: 'Test Omáčky', nameEn: 'Test Sauces' } });
      await as(adult).post(`/inbox/${productItem.id}/resolve`).send({
        newProduct: { name: 'Kečup e2e', categoryId: cat.id, defaultUnit: 'KG' },
      }).expect(200);

      const recentMappings = await as(adult).get('/item-mappings?recent=1&limit=5').expect(200);
      expect(Array.isArray(recentMappings.body)).toBe(true);
      expect(recentMappings.body.length).toBeGreaterThan(0);
      expect(recentMappings.body[0].product).toHaveProperty('category');

      const warning1 = await prisma.inboxItem.create({
        data: { type: 'PRICE_WARNING', entityType: 'RECEIPT', entityId: receipt.id },
      });
      const warning2 = await prisma.inboxItem.create({
        data: { type: 'PRICE_WARNING', entityType: 'RECEIPT', entityId: randomUUID() },
      });
      const dismissRes = await as(adult)
        .post('/inbox/bulk-dismiss')
        .send({ ids: [warning1.id, warning2.id] })
        .expect(201);
      expect(dismissRes.body).toMatchObject([
        { id: warning1.id, success: true },
        { id: warning2.id, success: true },
      ]);
      expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: warning1.id } })).toMatchObject({ status: 'DISMISSED' });
    });
  });
});

