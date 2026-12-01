import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, beforeAll } from 'vitest';
import { AI_SETTINGS_KEY } from '../src/ai/ai-settings.js';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';

const RUN = `p3${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;
const API = '/api/v1';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(32, '0');
let uidCounter = Date.now() % 1_000_000_000;
const newUid = () => `O-${hex(++uidCounter)}`;

let ipCounter = 0;
const nextIp = () => `10.${(ipCounter++ % 200) + 20}.${Date.now() % 250}.${(ipCounter * 11) % 250}`;

describe('MONET Product Catalogue (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let ekasa: EkasaClient;
  let adult: string;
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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    (app as unknown as { set(k: string, v: unknown): void }).set('trust proxy', true);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    ekasa = app.get(EkasaClient);

    // Mock fetchFn so we don't hit real eKasa
    ekasa.fetchFn = (async () => {
      return new Response(JSON.stringify({}), { status: 503 });
    }) as any;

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

    const acc = await as(adult)
      .post('/accounts')
      .send({ name: `Card ${RUN}`, type: 'BANK', currency: 'EUR', openingBalance: '100.00', openingDate: '2026-01-01' })
      .expect(201);
    accountId = acc.body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('Brands', () => {
    it('allows ADULT/ADMIN to manage brands, blocks CHILD', async () => {
      // CHILD blocked
      await as(child).post('/brands').send({ name: 'Coca-Cola' }).expect(403);

      // ADULT can create
      const res = await as(adult).post('/brands').send({ name: 'Coca-Cola' }).expect(201);
      expect(res.body.name).toBe('Coca-Cola');

      // Prevent case-insensitive duplicates
      const duplicate = await as(adult).post('/brands').send({ name: 'coca-cola' }).expect(409);
      expect(duplicate.body.error).toBe('BRAND_ALREADY_EXISTS');

      // List brands
      const list = await as(adult).get('/brands').expect(200);
      expect(list.body.some((b: any) => b.name === 'Coca-Cola')).toBe(true);

      // Update brand
      await as(adult)
        .put(`/brands/${res.body.id}`)
        .send({ name: 'Coca-Cola Company', updatedAt: res.body.updatedAt })
        .expect(200);
    });

    it('reports a duplicate when two case variants are created together', async () => {
      const responses = await Promise.all([
        as(adult).post('/brands').send({ name: `Concurrent Brand ${RUN}` }),
        as(adult).post('/brands').send({ name: `concurrent brand ${RUN}` }),
      ]);
      expect(responses.map((res) => res.status).sort((a, b) => a - b)).toEqual([201, 409]);
      expect(responses.find((res) => res.status === 409)?.body.error).toBe('BRAND_ALREADY_EXISTS');
    });
  });

  describe('Products & Variants', () => {
    it('allows product and variant lifecycle', async () => {
      const brand = await as(adult).post('/brands').send({ name: `Pepsi ${RUN}` }).expect(201);

      // Create product
      const product = await as(adult)
        .post('/products')
        .send({ name: 'Pepsi Max', brandId: brand.body.id, defaultUnit: 'L' })
        .expect(201);
      expect(product.body.name).toBe('Pepsi Max');

      // Create variant
      const variant1 = await as(adult)
        .post('/product-variants')
        .send({ productId: product.body.id, name: '1.5L', sizeAmount: '1.5', sizeUnit: 'L' })
        .expect(201);
      expect(variant1.body.name).toBe('1.5L');

      // Prevent duplicate variant name
      await as(adult)
        .post('/product-variants')
        .send({ productId: product.body.id, name: '1.5L', sizeAmount: '1.5', sizeUnit: 'L' })
        .expect(409);

      // Get product details (includes variants)
      const detail = await as(adult).get(`/products/${product.body.id}`).expect(200);
      expect(detail.body.variants).toHaveLength(1);

      // List products
      const list = await as(adult).get(`/products?search=pepsi`).expect(200);
      expect(list.body.items).toHaveLength(1);
    });

    it('compares the latest receipt price per merchant and unit independently of the history page', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
      const product = await prisma.product.create({ data: { name: 'Price history product', defaultUnit: 'PIECE' } });
      const variant = await prisma.productVariant.create({
        data: { productId: product.id, name: '500 g', sizeAmount: '0.5', sizeUnit: 'KG' },
      });
      const shopA = await prisma.merchant.create({ data: { name: 'Price test A' } });
      const shopB = await prisma.merchant.create({ data: { name: 'Price test B' } });
      const seed = async (
        merchantId: string, day: string, rawName: string, totalPrice: string,
        status: 'PROCESSED' | 'FAILED' = 'PROCESSED', withVariant = false,
      ) => prisma.receipt.create({
        data: {
          merchantId, status, uid: newUid(), importedBy: user.id, accountId,
          failureReason: status === 'FAILED' ? 'FS_NOT_FOUND' : null,
          occurredOn: new Date(day), issuedAt: new Date(`${day}T12:00:00Z`),
          items: {
            create: [
              {
                position: 1, rawName, itemType: 'K', kind: 'ITEM', quantity: withVariant ? '2' : '1',
                totalPrice, productId: product.id,
                ...(withVariant ? {
                  productVariantId: variant.id, reviewedTotalPrice: '8.00',
                  normalizedUnit: 'PIECE', normalizedUnitPrice: '3.75',
                } : {}),
              },
              { position: 2, rawName: 'Discount', itemType: 'Z', kind: 'DISCOUNT', quantity: '1', totalPrice: '1.00', productId: product.id },
            ],
          },
        },
      });

      await seed(shopA.id, '2025-06-01', 'Bulk 1 kg', '3.00');
      await seed(shopB.id, '2025-06-02', 'Bulk 1 kg', '5.00');
      await seed(shopB.id, '2025-06-03', 'Single', '2.00');
      const latest = await seed(shopA.id, '2025-06-04', 'Pack', '7.50', 'PROCESSED', true);
      await seed(shopA.id, '2025-06-05', 'Failed pack 1 kg', '1.50', 'FAILED');

      const endpoint = `/products/${product.id}/price-history`;
      await as(child).get(endpoint).expect(403);
      const { body } = await as(adult).get(endpoint).query({ pageSize: 1 }).expect(200);
      expect(body.total).toBe(4);
      expect(body.items).toMatchObject([
        { receiptId: latest.id, variant: '500 g', shelfUnitPrice: '4.0000', normalizedUnitPrice: '8.0000', normalizedUnit: 'KG' },
      ]);
      expect(body.comparison).toMatchObject([
        { merchant: { id: shopA.id }, occurredOn: '2025-06-04', normalizedUnitPrice: '8.0000', normalizedUnit: 'KG' },
        { merchant: { id: shopB.id }, occurredOn: '2025-06-03', normalizedUnitPrice: '2.0000', normalizedUnit: 'PIECE' },
        { merchant: { id: shopB.id }, occurredOn: '2025-06-02', normalizedUnitPrice: '5.0000', normalizedUnit: 'KG' },
      ]);
      const oldest = await as(adult).get(endpoint).query({ page: 4, pageSize: 1 }).expect(200);
      expect(oldest.body.items).toMatchObject([{ occurredOn: '2025-06-01', normalizedUnitPrice: '3.0000' }]);
      expect(oldest.body.comparison).toEqual(body.comparison);
    });

    it('previews and audits product merging with variant, mapping and receipt history', async () => {
      // Create source and target products
      const b = await as(adult).post('/brands').send({ name: `BrandMerge ${RUN}` }).expect(201);

      const sourceProd = await as(adult)
        .post('/products')
        .send({ name: `Source Pepsi`, brandId: b.body.id })
        .expect(201);
      const targetProd = await as(adult)
        .post('/products')
        .send({ name: `Target Pepsi`, brandId: b.body.id })
        .expect(201);

      // Add identical variant names to both to test duplicate variant merge resolution
      const sourceVar = await as(adult)
        .post('/product-variants')
        .send({ productId: sourceProd.body.id, name: '500ml', sizeAmount: '0.5', sizeUnit: 'L' })
        .expect(201);
      const targetVar = await as(adult)
        .post('/product-variants')
        .send({ productId: targetProd.body.id, name: '500ml', sizeAmount: '0.5', sizeUnit: 'L' })
        .expect(201);

      // Add unique variant on source product
      await as(adult)
        .post('/product-variants')
        .send({ productId: sourceProd.body.id, name: '2L', sizeAmount: '2', sizeUnit: 'L' })
        .expect(201);

      // Seed item mapping for source product
      const mapping = await as(adult)
        .post('/item-mappings')
        .send({ normalizedName: 'Pepsi Max 500ml', productId: sourceProd.body.id, productVariantId: sourceVar.body.id, source: 'MANUAL' })
        .expect(201);

      const sourcePath = `/products/${sourceProd.body.id}`;
      await as(child).get(`${sourcePath}/merge-preview`).expect(403);
      const emptyPreview = await as(adult).get(`${sourcePath}/merge-preview`).expect(200);
      expect(emptyPreview.body.receiptItemCount).toBe(0);

      const importer = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
      const receipt = await prisma.receipt.create({
        data: {
          uid: newUid(), status: 'PROCESSED', accountId, importedBy: importer.id,
          items: { create: [
            { position: 0, rawName: 'Pepsi Max 500ml', itemType: 'K', kind: 'ITEM', quantity: 1,
              totalPrice: '1.25', productId: sourceProd.body.id, productVariantId: sourceVar.body.id },
            { position: 1, rawName: 'Pepsi Max', itemType: 'K', kind: 'ITEM', quantity: 1,
              totalPrice: '1.50', productId: sourceProd.body.id },
          ] },
        },
        include: { items: { orderBy: { position: 'asc' } } },
      });

      await as(adult).post(`${sourcePath}/merge`)
        .send({ targetProductId: String(sourceProd.body.id).toUpperCase() }).expect(400);
      const stale = await as(adult).post(`${sourcePath}/merge`)
        .send({ targetProductId: targetProd.body.id, expectedReceiptItemCount: 0 }).expect(409);
      expect(stale.body.error).toBe('MERGE_RECEIPT_ITEM_COUNT_CHANGED');
      const stillLinked = await prisma.receiptItem.findMany({ where: { receiptId: receipt.id }, orderBy: { position: 'asc' } });
      expect(stillLinked).toMatchObject(receipt.items);
      const mergeAudit = { entityId: targetProd.body.id as string, action: 'product.merge' };
      expect(await prisma.auditLog.count({ where: mergeAudit })).toBe(0);

      const preview = await as(adult).get(`${sourcePath}/merge-preview`).expect(200);
      expect(preview.body.receiptItemCount).toBe(2);

      // Merge source into target
      await as(adult)
        .post(`${sourcePath}/merge`)
        .send({ targetProductId: targetProd.body.id, expectedReceiptItemCount: preview.body.receiptItemCount })
        .expect(201);

      // Source product should be deleted
      await as(adult).get(`/products/${sourceProd.body.id}`).expect(404);

      // Target product should have the merged variants (500ml from target, 2L transferred from source)
      const detail = await as(adult).get(`/products/${targetProd.body.id}`).expect(200);
      expect(detail.body.variants).toHaveLength(2);
      expect(detail.body.variants.some((v: any) => v.name === '2L' && v.productId === targetProd.body.id)).toBe(true);

      // Item mapping should now point to target product and target variant (for 500ml)
      const mapDetail = await as(adult).get(`/item-mappings/${mapping.body.id}`).expect(200);
      expect(mapDetail.body.productId).toBe(targetProd.body.id);
      expect(mapDetail.body.productVariantId).toBe(targetVar.body.id);

      const moved = await prisma.receiptItem.findMany({ where: { receiptId: receipt.id }, orderBy: { position: 'asc' } });
      expect(moved).toHaveLength(2);
      expect(moved.map(({ id, productId, productVariantId, rawName, totalPrice }) => ({
        id, productId, productVariantId, rawName, totalPrice,
      }))).toEqual(receipt.items.map(({ id, position, rawName, totalPrice }) => ({
        id, productId: targetProd.body.id, productVariantId: position === 0 ? targetVar.body.id : null, rawName, totalPrice,
      })));
      const audit = await prisma.auditLog.findMany({ where: mergeAudit });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        before: { sourceId: sourceProd.body.id }, after: { targetId: targetProd.body.id },
      });
    });
  });

  describe('Shared receipt classification', () => {
    const rawName = `Capsules ${RUN}`;
    async function importLine(ico: string, name = rawName) {
      const uid = newUid();
      ekasa.fetchFn = async () => new Response(JSON.stringify({
        returnValue: 0,
        receipt: {
          receiptId: uid, ico, issueDate: '15.03.2026 14:05:09', totalPrice: 2.5, type: 'PD',
          items: [{ itemType: 'K', name, quantity: 1, price: 2.5 }],
          organization: { ico, name: `Shop ${ico}` },
        },
      }));
      const { body } = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      expect(body.transactionId).toBeTruthy();
      return body;
    }

    it('previews both scopes, first mappings on booked receipts, and explicitly selected history', async () => {
      const a = await importLine('05112233');
      const b = await importLine('05112233', `  CAPSULES   ${RUN.toUpperCase()} `);
      const c = await importLine('05112234');
      const preview = (id: string, scope = 'SHOP', history = false) =>
        as(adult).get(`/receipt-items/${id}/classification?scope=${scope}&history=${history}`).expect(200);
      const classify = (id: string) => as(adult).post(`/receipt-items/${id}/classification`);
      const item = a.items[0];
      const category = (await as(adult).get('/categories').expect(200)).body[0];

      await as(child).get(`/receipt-items/${item.id}/classification`).expect(403);
      const first = (await preview(item.id)).body;
      expect(first.suggestion).toBeNull();
      expect(first.lines.map((line: { id: string }) => line.id)).toEqual([item.id, b.items[0].id]);
      expect(first.lines.every((line: { booked: boolean; open: boolean }) => line.booked && line.open)).toBe(true);
      expect((await as(adult).get(`/receipts/${a.id}`).expect(200)).body.items[0].classificationOpen).toBe(true);
      await classify(item.id).send({
        scope: 'SHOP', revision: first.revision, newProductName: `Coffee pods ${RUN}`, categoryId: category.id,
      }).expect(201, { updated: 2 });
      await classify(item.id).send({
        scope: 'SHOP', revision: first.revision, newProductName: `Another ${RUN}`, categoryId: category.id,
      }).expect(409);
      const booked = (await as(adult).get(`/receipts/${a.id}`).expect(200)).body;
      expect(booked.transactionId).toBe(a.transactionId);
      expect(booked.items[0].classificationOpen).toBe(false);
      const shopProduct = booked.items[0].productId;
      const search = await as(adult).get('/products').query({ search: category.nameSk }).expect(200);
      expect(search.body.items.some((product: { id: string }) => product.id === shopProduct)).toBe(true);

      const global = (await preview(c.items[0].id, 'GLOBAL')).body;
      expect(global.lines.map((line: { id: string }) => line.id)).toEqual([c.items[0].id]);
      await classify(c.items[0].id).send({
        scope: 'GLOBAL', revision: global.revision, newProductName: `Coffee pods ${RUN.toUpperCase()}`, categoryId: category.id,
      }).expect(409);
      const alternative = (await as(adult).post('/products').send({ name: `Alternative ${RUN}` }).expect(201)).body;
      const variant = (await as(adult).post('/product-variants').send({
        productId: alternative.id, name: '12 pieces', sizeAmount: '12', sizeUnit: 'PIECE',
      }).expect(201)).body;
      await classify(c.items[0].id).send({
        scope: 'GLOBAL', revision: global.revision, productId: alternative.id, variantId: variant.id, categoryId: category.id,
      }).expect(201, { updated: 1 });
      expect((await importLine('05112235')).items[0]).toMatchObject({ productId: alternative.id, productVariantId: variant.id });
      const later = await importLine('05112233');
      expect(later.items[0].productId).toBe(shopProduct);

      const settled = (await preview(item.id)).body;
      expect(settled.lines).toHaveLength(1);
      await classify(item.id).send({ scope: 'SHOP', revision: settled.revision, productId: alternative.id }).expect(201, { updated: 1 });
      expect((await as(adult).get(`/receipts/${later.id}`)).body.items[0].productId).toBe(shopProduct);
      const history = (await preview(item.id, 'SHOP', true)).body;
      expect(history.lines).toHaveLength(3);
      await classify(item.id).send({ scope: 'SHOP', history: true, revision: history.revision, productId: alternative.id })
        .expect(201, { updated: 3 });
      expect((await as(adult).get(`/receipts/${later.id}`)).body.items[0].productId).toBe(alternative.id);
    });

    it('refreshes a late catalogue suggestion and only applies it after approval with AI on', async () => {
      const receipt = await importLine('05112233', `AI line ${RUN}`);
      const [item] = receipt.items;
      const key = AI_SETTINGS_KEY;
      const previous = await prisma.setting.findUnique({ where: { key } });
      const configureAi = (aiProvider: 'OFF' | 'OPENAI') => prisma.setting.upsert({
        where: { key }, create: { key, value: { aiProvider } }, update: { value: { aiProvider } },
      });
      try {
        await configureAi('OPENAI');
        const path = `/receipt-items/${item.id}/classification`;
        const { body } = await as(adult).get(path).expect(200);
        expect(body).toMatchObject({ aiEnabled: true, suggestion: null });
        const { body: product } = await as(adult).post('/products').send({ name: `Suggested ${RUN}` }).expect(201);
        const suggestion = await prisma.inboxItem.create({ data: {
          type: 'AI_SUGGESTION', entityType: 'RECEIPT_ITEM', entityId: item.id,
          payload: { productId: product.id, confidence: 0.92 },
        } });
        const { body: refresh } = await as(adult).get(`${path}/suggestion`).expect(200);
        expect(refresh).toMatchObject({ aiEnabled: true, suggestion: { id: suggestion.id, productName: product.name, confidence: 0.92 } });
        await as(child).get(`${path}/suggestion`).expect(403);
        expect((await as(adult).get(`/receipts/${receipt.id}`)).body.items[0].productId).toBeNull();
        const approve = () => as(adult).post(path).send({ scope: 'SHOP', revision: body.revision, suggestionId: suggestion.id });
        await configureAi('OFF');
        await as(adult).get(`${path}/suggestion`).expect(200, { aiEnabled: false, suggestion: null });
        await approve().expect(409);
        await configureAi('OPENAI');
        await approve().expect(201, { updated: 1 });
        expect((await as(adult).get(`/receipts/${receipt.id}`)).body.items[0].mappingSource).toBe('AI');
      } finally {
        if (previous) {
          await prisma.setting.update({ where: { key }, data: { value: previous.value ?? Prisma.JsonNull, updatedAt: previous.updatedAt } });
        } else {
          await prisma.setting.deleteMany({ where: { key } });
        }
      }
    });
  });

  describe('Receipt Auto-Resolution & Manual Mapping', () => {
    it('resolves mappings automatically at import and updates them manually', async () => {
      // 1. Create a merchant
      const merchant = await prisma.merchant.create({
        data: { name: `Tesco ${RUN}`, ico: `9999${Date.now() % 10000}` },
      });

      // 2. Create products and global mapping
      const p = await as(adult).post('/products').send({ name: 'Milk 1.5%' }).expect(201);
      const v = await as(adult).post('/product-variants').send({ productId: p.body.id, name: '1L', sizeAmount: '1', sizeUnit: 'L' }).expect(201);

      // Seed global mapping
      await as(adult)
        .post('/item-mappings')
        .send({ normalizedName: 'mlieko polotucne 1l', productId: p.body.id, productVariantId: v.body.id, source: 'MANUAL' })
        .expect(201);

      // Seed merchant-specific mapping (should override global or match)
      const p2 = await as(adult).post('/products').send({ name: 'Special Milk' }).expect(201);
      await as(adult)
        .post('/item-mappings')
        .send({ merchantId: merchant.id, normalizedName: 'mlieko polotucne 1l', productId: p2.body.id, source: 'MANUAL' })
        .expect(201);

      // 3. Mock eKasa parse import
      const uid = newUid();

      // Inject parsed result to ReceiptsService.apply
      // In this test environment, we directly call `ReceiptsService.apply` or mock the client to return it
      // Let's call simulate import by putting mock values in fetchFn
      ekasa.fetchFn = (async () => {
        return new Response(JSON.stringify({
          returnValue: 0,
          receipt: {
            receiptId: uid,
            ico: merchant.ico,
            issueDate: '15.03.2026 14:05:09',
            totalPrice: 2.50,
            type: 'PD',
            cashRegisterCode: '88800000000000001',
            items: [
              { itemType: 'K', vatRate: 10, name: 'MLIEKO POLOTUCNE  1L', quantity: 1, price: 2.50 }
            ],
            organization: { ico: merchant.ico, name: merchant.name, streetName: 'Main', propertyRegistrationNumber: '1', municipality: 'Košice', postalCode: '04001' },
          }
        }), { status: 200 });
      }) as any;

      // Import
      const imported = await as(adult).post('/receipts').send({ qrPayload: uid, accountId }).expect(201);
      expect(imported.body.status).toBe('PROCESSED');
      expect(imported.body.items).toHaveLength(1);

      // Verify that the merchant-scoped mapping was preferred (pointed to Special Milk, productId = p2)
      expect(imported.body.items[0].productId).toBe(p2.body.id);
      expect(imported.body.items[0].productVariantId).toBeNull(); // merchant map had no variant
      expect(imported.body.items[0].mappingSource).toBe('MANUAL');

      // 4. Test manual mapping update on a receipt item (PUT /receipt-items/:id)
      const itemId = imported.body.items[0].id;
      const updatedItem = await as(adult)
        .put(`/receipt-items/${itemId}`)
        .send({ productId: p.body.id, productVariantId: v.body.id })
        .expect(200);

      expect(updatedItem.body.productId).toBe(p.body.id);
      expect(updatedItem.body.productVariantId).toBe(v.body.id);
      expect(updatedItem.body.mappingSource).toBe('MANUAL');

      // Verify that item_mappings table was automatically upserted/updated for this merchant and name
      const merchantMaps = await as(adult).get(`/item-mappings?merchantId=${merchant.id}`).expect(200);
      const match = merchantMaps.body.find((m: any) => m.normalizedName === 'mlieko polotucne 1l');
      expect(match).toBeDefined();
      expect(match.productId).toBe(p.body.id);
      expect(match.productVariantId).toBe(v.body.id);

      const detail = await as(adult).get(`/receipts/${imported.body.id}`).expect(200);
      expect(detail.body.items[0]).toMatchObject({ productName: 'Milk 1.5%', variantName: '1L' });

      await as(adult).put(`/receipt-items/${itemId}`)
        .send({ productId: p.body.id, productVariantId: null }).expect(200);
      const withoutVariant = await as(adult).get(`/receipts/${imported.body.id}`).expect(200);
      expect(withoutVariant.body.items[0]).toMatchObject({
        productName: 'Milk 1.5%',
        productVariantId: null,
        variantName: null,
      });

      const audit = await prisma.auditLog.findMany({ where: { entityId: itemId, action: 'receipt_item.update' } });
      expect(audit).toHaveLength(2);
      expect(audit).toEqual(expect.arrayContaining([
        expect.objectContaining({ before: expect.objectContaining({ productId: p2.body.id }) }),
        expect.objectContaining({ before: expect.objectContaining({ productVariantId: v.body.id }) }),
      ]));
      for (const entry of audit) expect(entry.before).not.toHaveProperty('receipt');
    });
  });
});
