import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config/app-config.js';
import type { Env } from '../src/config/env.js';
import { configureOpenApi } from '../src/openapi.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';
const FOOD = '/service/food';
const PRINCIPALS = '/admin/service-principals/food';
const CATEGORIES = `${PRINCIPALS}/categories`;
const run = randomUUID();

interface IssuedCredential {
  id: string;
  token: string;
}

interface FoodPage<T> {
  items: T[];
  snapshotWatermark: string;
  nextCursor: string;
  hasMore: boolean;
}

interface PurchaseChange {
  lineId: string;
  lineVersion: number;
  deleted: boolean;
  quantity?: string;
  merchantLabel?: string;
}

function barrier() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function createApp(enabled: boolean, openApi = false) {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AppConfig)
    .useFactory({
      factory: (config: ConfigService<Env, true>) => {
        const appConfig = new AppConfig(config);
        const get: AppConfig['get'] = (key) =>
          key === 'DALI_FOOD_SERVICE_ENABLED'
            ? (enabled as ReturnType<typeof appConfig.get<typeof key>>)
            : config.get(key, { infer: true });
        appConfig.get = get;
        return appConfig;
      },
      inject: [ConfigService],
    })
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  if (openApi) configureOpenApi(app);
  await app.init();
  return app;
}

describe('DALI read-only food API (integration)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adminId: string;
  let admin: string;
  let adultId: string;
  let adult: string;
  let inactiveAdmin: string;

  const as = (token?: string, method: 'get' | 'post' | 'put' | 'delete' = 'get', target = app) =>
    (path: string) => {
      const call = request(target.getHttpServer())[method](API + path);
      return token ? call.set('Authorization', `Bearer ${token}`) : call;
    };

  const issue = async (label: string) => {
    const response = await as(admin, 'post')(PRINCIPALS).send({ name: `${label} ${run}` }).expect(201);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.scope).toBe('food.read');
    return response.body as IssuedCredential;
  };

  const setFoodCategory = (categoryId: string, approved: boolean) =>
    as(admin, 'put')(`${CATEGORIES}/${categoryId}`).send({ approved }).expect(204);

  beforeAll(async () => {
    app = await createApp(true, true);
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const accountAdmin = await db.user.create({
      data: { email: `dali-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN' },
    });
    const accountAdult = await db.user.create({
      data: { email: `dali-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT' },
    });
    const accountInactive = await db.user.create({
      data: { email: `dali-inactive-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', isActive: false },
    });
    adminId = accountAdmin.id;
    adultId = accountAdult.id;
    admin = await jwt.signAsync({ sub: adminId, role: 'ADMIN' });
    adult = await jwt.signAsync({ sub: adultId, role: 'ADULT' });
    inactiveAdmin = await jwt.signAsync({ sub: accountInactive.id, role: 'ADMIN' });
  });

  afterAll(async () => app?.close());

  it('keeps service routes disabled when the feature flag is off', async () => {
    const enabled = await as(admin)('/settings').expect(200);
    expect(enabled.body.daliFoodServiceEnabled).toBe(true);
    const credential = await issue('Disabled flag');
    const disabledApp = await createApp(false);
    try {
      await as(credential.token, 'get', disabledApp)(`${FOOD}/capabilities`).expect(404);
      await as(admin, 'get', disabledApp)(PRINCIPALS).expect(404);
      const disabled = await as(admin, 'get', disabledApp)('/settings').expect(200);
      expect(disabled.body.daliFoodServiceEnabled).toBe(false);
      await as(admin, 'get', disabledApp)(CATEGORIES).expect(404);
      await as(admin, 'put', disabledApp)(`${CATEGORIES}/${randomUUID()}`).send({ approved: true }).expect(404);
      await as(undefined, 'get', disabledApp)('/health').expect(200);
    } finally {
      await disabledApp.close();
    }
  });

  it('limits category settings to active administrators and validates the category and approval', async () => {
    const { token } = await issue('Category management boundary');
    const category = await db.category.create({
      data: { nameEn: `Deleted ${run}`, nameSk: `Odstránené ${run}`, deletedAt: new Date() },
    });
    const categoryPath = `${CATEGORIES}/${category.id}`;

    await as()(CATEGORIES).expect(401);
    for (const denied of [adult, inactiveAdmin, token]) {
      await as(denied)(CATEGORIES).expect(403);
      await as(denied, 'put')(categoryPath).send({ approved: true }).expect(403);
    }

    await as(admin, 'put')(categoryPath).send({ approved: true }).expect(404);
    await as(admin, 'put')(`${CATEGORIES}/${randomUUID()}`).send({ approved: true }).expect(404);
    await as(admin, 'put')(`${CATEGORIES}/not-a-uuid`).send({ approved: true }).expect(400);

    for (const body of [{}, { approved: null }, { approved: 'true' }, { approved: true, categoryId: category.id }]) {
      await as(admin, 'put')(categoryPath).send(body).expect(400);
    }
    const listing = await as(admin)(CATEGORIES).expect(200);
    expect(listing.headers['cache-control']).toContain('no-store');
    expect(listing.body).not.toContainEqual(expect.objectContaining({ id: category.id }));
    expect(await db.auditLog.count({ where: { entityType: 'food_service_category', entityId: category.id } })).toBe(0);
  });

  it('updates and audits only the selected live category, including repeated and concurrent requests', async () => {
    const category = await db.category.create({
      data: { nameEn: `Parent Food ${run}`, nameSk: `Rodič Jedlo ${run}` },
    });
    const child = await db.category.create({
      data: { nameEn: `Child Food ${run}`, nameSk: `Dieťa Jedlo ${run}`, parentId: category.id },
    });
    const parentProduct = await db.product.create({ data: { name: 'Parent product', categoryId: category.id } });
    const childProduct = await db.product.create({ data: { name: 'Child product', categoryId: child.id } });
    const expectedParent = { id: category.id, nameEn: category.nameEn, nameSk: category.nameSk, parentId: null };
    const expectedChild = { id: child.id, nameEn: child.nameEn, nameSk: child.nameSk, parentId: category.id, approved: false };
    const before = await as(admin)(CATEGORIES).expect(200);
    expect(before.body).toContainEqual({ ...expectedParent, approved: false });
    expect(before.body).toContainEqual(expectedChild);

    await setFoodCategory(category.id, false);
    await Promise.all([setFoodCategory(category.id, true), setFoodCategory(category.id.toUpperCase(), true)]);
    const after = await as(admin)(CATEGORIES).expect(200);
    expect(after.body).toContainEqual({ ...expectedParent, approved: true });
    expect(after.body).toContainEqual(expectedChild);

    const { token } = await issue('Category exact scope');
    const catalogue = (await as(token)(`${FOOD}/catalogue`).expect(200)).body as FoodPage<{ productId: string }>;
    expect(catalogue.items).toContainEqual(expect.objectContaining({ productId: parentProduct.id }));
    expect(catalogue.items).not.toContainEqual(expect.objectContaining({ productId: childProduct.id }));

    await Promise.all([setFoodCategory(category.id, false), setFoodCategory(category.id, false)]);
    const current = await as(admin)(CATEGORIES).expect(200);
    expect(current.body).toContainEqual({ ...expectedParent, approved: false });
    expect(current.body).toContainEqual(expectedChild);
    const change = (await as(token)(`${FOOD}/catalogue`).query({ cursor: catalogue.nextCursor }).expect(200))
      .body as FoodPage<{ productId: string }>;
    expect(change.items).toEqual([{ productId: parentProduct.id, updatedAt: expect.any(String), deleted: true }]);

    const audit = await db.auditLog.findMany({
      where: { entityType: 'food_service_category', entityId: category.id },
      select: { action: true, actorId: true, before: true, after: true },
      orderBy: { id: 'asc' },
    });
    expect(audit).toEqual([
      { action: 'food_service_category.approve', actorId: adminId, before: { approved: false }, after: { approved: true } },
      { action: 'food_service_category.remove', actorId: adminId, before: { approved: true }, after: { approved: false } },
    ]);
  });

  it('denies direct runtime approval writes and checks the administrator inside the approval function', async () => {
    const category = await db.category.create({
      data: { nameEn: `Restricted ${run}`, nameSk: `Obmedzené ${run}` },
    });
    const [privileges] = await db.$queryRaw<Array<{ role: string; insert: boolean; update: boolean; delete: boolean; truncate: boolean; publicExecute: boolean }>>`
      SELECT current_user AS role,
        has_table_privilege('service_food_categories', 'INSERT') AS insert,
        has_table_privilege('service_food_categories', 'UPDATE') AS update,
        has_table_privilege('service_food_categories', 'DELETE') AS delete,
        has_table_privilege('service_food_categories', 'TRUNCATE') AS truncate,
        EXISTS (
          SELECT FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
          WHERE p.oid = 'food_set_category_approval(uuid,uuid,boolean)'::regprocedure
            AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        ) AS "publicExecute"
    `;
    expect(privileges).toEqual({ role: 'app', insert: false, update: false, delete: false, truncate: false, publicExecute: false });
    await expect(db.$executeRaw`INSERT INTO service_food_categories (category_id) VALUES (${category.id}::uuid)`)
      .rejects.toMatchObject({ meta: { driverAdapterError: { cause: { originalCode: '42501' } } } });

    const [attempt] = await db.$queryRaw<Array<{ result: string }>>`
      SELECT food_set_category_approval(${adultId}::uuid, ${category.id}::uuid, true) AS result
    `;
    expect(attempt.result).toBe('forbidden');

    const rollback = new Error('Rollback approval fixture');
    await expect(db.$transaction(async (tx) => {
      const [approval] = await tx.$queryRaw<Array<{ result: string }>>`
        SELECT food_set_category_approval(${adminId}::uuid, ${category.id}::uuid, true) AS result
      `;
      expect(approval.result).toBe('ok');
      throw rollback;
    })).rejects.toBe(rollback);
    const listing = await as(admin)(CATEGORIES).expect(200);
    expect(listing.body).toContainEqual(expect.objectContaining({ id: category.id, approved: false }));
    expect(await db.auditLog.count({ where: { entityType: 'food_service_category', entityId: category.id } })).toBe(0);
  });

  it('isolates principals from existing user routes and audits credential lifecycle without secrets', async () => {
    await as()(`${FOOD}/capabilities`).expect(401);
    await as(admin)(`${FOOD}/capabilities`).expect(401);
    await as(adult, 'post')(PRINCIPALS).send({ name: 'Adult cannot issue' }).expect(403);
    const issued = await issue('Lifecycle');
    const capabilities = await as(issued.token)(`${FOOD}/capabilities`).expect(200);
    expect(capabilities.headers['cache-control']).toContain('no-store');
    expect(capabilities.body).toEqual({
      contractVersion: 1,
      enabledCapabilities: ['catalogue', 'purchases', 'prices', 'offers'],
      pageLimits: { default: 50, max: 100 },
    });

    for (const path of [
      '/accounts',
      '/transactions',
      '/receipts',
      `/receipts/${randomUUID()}`,
      '/products',
      '/leaflets/offers',
      '/health',
      PRINCIPALS,
    ]) {
      await as(issued.token)(path).expect(403);
    }
    await as(issued.token, 'post')('/auth/login').send({ email: 'nobody@test.invalid', password: 'fixture' }).expect(403);
    await as()('/health').expect(200);
    await as(admin)('/accounts').expect(200);

    const listing = await as(admin)(PRINCIPALS).expect(200);
    expect(listing.text.includes(issued.token)).toBe(false);
    expect(listing.text).not.toMatch(/"(token|verifier|digest)"/i);
    const rotatedResponse = await as(admin, 'post')(`${PRINCIPALS}/${issued.id.toUpperCase()}/rotate`).expect(200);
    expect(rotatedResponse.headers['cache-control']).toContain('no-store');
    const rotated = rotatedResponse.body as IssuedCredential;
    expect(rotated.id).toBe(issued.id);
    expect(rotated.token === issued.token).toBe(false);
    await as(issued.token)(`${FOOD}/capabilities`).expect(401);
    await as(rotated.token)(`${FOOD}/capabilities`).expect(200);
    await as(admin, 'delete')(`${PRINCIPALS}/${issued.id}`).expect(204);
    await as(admin, 'delete')(`${PRINCIPALS}/${issued.id}`).expect(204);
    await as(rotated.token)(`${FOOD}/capabilities`).expect(401);
    await as(rotated.token)('/accounts').expect(403);

    const audit = await db.auditLog.findMany({
      where: { entityType: 'food_service_principal', entityId: issued.id },
      select: { action: true, actorId: true, before: true, after: true },
      orderBy: { id: 'asc' },
    });
    expect(audit.map(({ action }) => action)).toEqual([
      'food_service_principal.issue',
      'food_service_principal.rotate',
      'food_service_principal.revoke',
    ]);
    expect(audit.every(({ actorId }) => actorId === adminId)).toBe(true);
    const serialized = JSON.stringify(audit);
    expect(serialized.includes(issued.token) || serialized.includes(rotated.token)).toBe(false);
    expect(serialized).not.toMatch(/"(token|verifier|digest)"/i);
  });

  it('publishes service data and administrator category operations with their separate OpenAPI security', async () => {
    const response = await as()('/openapi.json').expect(200);
    expect(response.body.components.securitySchemes.foodServiceBearer).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    for (const route of ['capabilities', 'catalogue', 'purchases', 'prices', 'offers']) {
      const endpoint = response.body.paths[`${API}${FOOD}/${route}`];
      expect(Object.keys(endpoint)).toEqual(['get']);
      expect(endpoint.get.security).toEqual([{ foodServiceBearer: [] }]);
      expect(endpoint.get.responses['200'].content['application/json'].schema.additionalProperties).toBe(false);
    }
    const purchasePage = response.body.paths[`${API}${FOOD}/purchases`].get.responses['200'].content['application/json'].schema;
    const [purchase, tombstone] = purchasePage.properties.items.items.oneOf;
    expect(purchase.additionalProperties).toBe(false);
    expect(tombstone.additionalProperties).toBe(false);
    expect(Object.keys(tombstone.properties).sort()).toEqual(['deleted', 'lineId', 'lineVersion', 'updatedAt']);

    const categoryList = response.body.paths[`${API}${CATEGORIES}`].get;
    const categoryWrite = response.body.paths[`${API}${CATEGORIES}/{id}`].put;
    expect(categoryList.security ?? response.body.security).toEqual([{ bearer: [] }]);
    expect(categoryWrite.security ?? response.body.security).toEqual([{ bearer: [] }]);
    const categoryRef = categoryList.responses['200'].content['application/json'].schema.items.$ref as string;
    const writeRef = categoryWrite.requestBody.content['application/json'].schema.$ref as string;
    const categorySchema = response.body.components.schemas[categoryRef.split('/').at(-1)!];
    const writeSchema = response.body.components.schemas[writeRef.split('/').at(-1)!];
    expect(Object.keys(categorySchema.properties).sort()).toEqual(['approved', 'id', 'nameEn', 'nameSk', 'parentId']);
    expect(writeSchema.properties).toEqual({ approved: { type: 'boolean' } });
    expect(writeSchema.required).toEqual(['approved']);
    expect(categoryWrite.responses['204']).toBeDefined();
  });

  it('exports only classified food fields and supports replay, corrections and deletion tombstones', async () => {
    const { token } = await issue('Food sync');
    const food = (route: string) => as(token)(`${FOOD}/${route}`);
    const category = await db.category.create({
      data: { nameEn: `Food ${run}`, nameSk: `Jedlo ${run}` },
    });
    const brand = await db.brand.create({ data: { name: `Brand ${run}` } });
    const milk = await db.product.create({
      data: { name: 'Milk', brandId: brand.id, categoryId: category.id, defaultUnit: 'KG' },
    });
    const flour = await db.product.create({
      data: { name: 'Flour', categoryId: category.id, defaultUnit: 'KG' },
    });
    const unknown = await db.product.create({ data: { name: 'Unclassified fixture' } });
    const variant = await db.productVariant.create({
      data: { productId: milk.id, name: '250 g', sizeAmount: '0.25', sizeUnit: 'KG', barcode: 'private-barcode' },
    });
    const merchant = await db.merchant.create({ data: { name: 'Fixture grocer', ico: `private-${run.slice(0, 8)}` } });
    const mapping = await db.itemMapping.create({
      data: {
        productId: milk.id,
        productVariantId: variant.id,
        merchantId: merchant.id,
        source: 'MANUAL',
        confirmedBy: adminId,
        normalizedName: 'private-mapping-name',
      },
    });
    const account = await db.account.create({
      data: { name: 'Private fixture account', type: 'BANK', currency: 'EUR', openingDate: new Date('2026-03-01') },
    });
    const receipt = await db.receipt.create({
      data: {
        uid: `O-${run.replaceAll('-', '').toUpperCase()}`,
        status: 'PROCESSED',
        importedBy: adminId,
        accountId: account.id,
        merchantId: merchant.id,
        occurredOn: new Date('2026-04-04'),
        currency: 'EUR',
        totalAmount: '927.37',
        rawJson: { privateMarker: 'private-receipt-evidence' },
        items: {
          create: [
            {
              position: 1, rawName: 'private-milk-line', itemType: 'K', kind: 'ITEM', quantity: '1',
              totalPrice: '3.49', vatRate: '20', productId: milk.id, productVariantId: variant.id,
            },
            {
              position: 2, rawName: 'private-flour-line', itemType: 'K', kind: 'ITEM', quantity: '1',
              totalPrice: '4.35', productId: flour.id,
            },
            {
              position: 3, rawName: 'private-unknown-line', itemType: 'K', kind: 'ITEM', quantity: '1',
              totalPrice: '1.00', productId: unknown.id,
            },
            {
              position: 4, rawName: 'private-discount-line', itemType: 'K', kind: 'DISCOUNT', quantity: '1',
              totalPrice: '-1.00', productId: milk.id,
            },
          ],
        },
      },
      include: { items: { orderBy: { position: 'asc' } } },
    });
    const [milkLine, flourLine, unknownLine, discountLine] = receipt.items;
    const offer = await db.promotionalOffer.create({
      data: {
        rawTitle: 'private-offer-title', merchantId: merchant.id, productId: milk.id, productVariantId: variant.id,
        unit: 'PIECE', sizeAmount: '0.25', sizeUnit: 'KG', promoPrice: '2.25', regularPrice: '3.49',
        validFrom: new Date('2026-04-01'), validTo: new Date('2026-04-11'), loyaltyProgram: 'Fixture points',
        externalKey: 'private-offer-source-key', createdById: adminId,
      },
    });

    expect((await food('purchases').expect(200)).body.items).toEqual([]);
    await setFoodCategory(category.id, true);

    const catalogueResponse = await food('catalogue').expect(200);
    const catalogue = catalogueResponse.body as FoodPage<{ productId: string }>;
    expect(catalogue.items.map(({ productId }) => productId).sort()).toEqual([milk.id, flour.id].sort());
    expect(catalogue.items.find(({ productId }) => productId === milk.id)).toEqual({
      productId: milk.id,
      name: milk.name,
      brand: brand.name,
      category: { nameEn: category.nameEn, nameSk: category.nameSk },
      unit: 'KG',
      variants: [{ variantId: variant.id, name: variant.name, packageSize: '0.250', packageUnit: 'KG' }],
      mappings: [{ mappingId: mapping.id, variantId: variant.id }],
      updatedAt: expect.any(String),
      deleted: false,
    });
    const offersResponse = await food('offers').expect(200);
    const offers = offersResponse.body as FoodPage<{ offerId: string }>;
    expect(offers.items).toEqual([{
      offerId: offer.id,
      productId: milk.id,
      variantId: variant.id,
      merchantId: merchant.id,
      merchantLabel: merchant.name,
      currency: 'EUR',
      unit: 'PIECE',
      packageSize: '0.250',
      packageUnit: 'KG',
      promotionPrice: '2.25',
      validFrom: '2026-04-01',
      validTo: '2026-04-11',
      loyaltyTerms: 'Fixture points',
      updatedAt: expect.any(String),
      deleted: false,
    }]);
    const pricesResponse = await food('prices').query({ productId: milk.id }).expect(200);
    expect(pricesResponse.body.items).toEqual([{
      productId: milk.id,
      comparableUnitPrice: '13.9600',
      currency: 'EUR',
      unit: 'KG',
      packageSize: '0.250',
      purchaseDate: '2026-04-04',
      coverageCount: 1,
      coverageFrom: '2026-04-04',
      coverageTo: '2026-04-04',
      comparability: 'comparable',
    }]);

    const firstResponse = await food('purchases').query({ pageSize: 1 }).expect(200);
    const first = firstResponse.body as FoodPage<PurchaseChange>;
    expect(first.hasMore).toBe(true);
    expect(first.items).toHaveLength(1);
    const pending = first.items[0].lineId === milkLine.id ? flourLine : milkLine;
    await db.receiptItem.update({ where: { id: pending.id }, data: { quantity: '2' } });
    const secondResponse = await food('purchases').query({ pageSize: 1, cursor: first.nextCursor }).expect(200);
    const second = secondResponse.body as FoodPage<PurchaseChange>;
    expect(second.hasMore).toBe(false);
    expect(second.snapshotWatermark).toBe(first.snapshotWatermark);
    expect(second.items).toEqual([expect.objectContaining({ lineId: pending.id, quantity: '1.000' })]);
    const replay = await food('purchases').query({ pageSize: 1, cursor: first.nextCursor }).expect(200);
    expect(replay.body).toEqual(second);
    const exportedMilk = [...first.items, ...second.items].find(({ lineId }) => lineId === milkLine.id);
    expect(exportedMilk).toEqual({
      lineId: milkLine.id,
      receiptId: receipt.id,
      productId: milk.id,
      variantId: variant.id,
      classification: 'food',
      quantity: '1.000',
      unit: 'PIECE',
      merchantId: merchant.id,
      merchantLabel: merchant.name,
      purchaseDate: '2026-04-04',
      lineVersion: expect.any(Number),
      updatedAt: expect.any(String),
      deleted: false,
    });
    const exported = [catalogueResponse, offersResponse, pricesResponse, firstResponse, secondResponse]
      .map(({ text }) => text).join('');
    for (const privateValue of ['private-', '927.37', account.id, adminId, unknown.id, unknownLine.id, discountLine.id]) {
      expect(exported.includes(privateValue)).toBe(false);
    }
    await food('catalogue').query({ cursor: first.nextCursor }).expect(400);
    await food('purchases').query({ cursor: 'not-a-cursor' }).expect(400);
    await food('purchases').query({ pageSize: 101 }).expect(400);

    const corrected = (await food('purchases').query({ cursor: second.nextCursor }).expect(200)).body as FoodPage<PurchaseChange>;
    expect(corrected.items).toEqual([expect.objectContaining({
      lineId: pending.id,
      lineVersion: second.items[0].lineVersion + 1,
      quantity: '2.000',
      deleted: false,
    })]);
    await db.receiptItem.delete({ where: { id: pending.id } });
    await db.promotionalOffer.delete({ where: { id: offer.id } });
    const removed = (await food('purchases').query({ cursor: corrected.nextCursor }).expect(200)).body as FoodPage<PurchaseChange>;
    expect(removed.items).toEqual([{
      lineId: pending.id,
      lineVersion: corrected.items[0].lineVersion + 1,
      updatedAt: expect.any(String),
      deleted: true,
    }]);
    const staleSnapshot = (await food('purchases').query({ pageSize: 1, cursor: first.nextCursor }).expect(200))
      .body as FoodPage<PurchaseChange>;
    expect(staleSnapshot.snapshotWatermark).toBe(first.snapshotWatermark);
    expect(staleSnapshot.items).toEqual([]);
    expect(staleSnapshot.hasMore).toBe(false);
    const removedOffers = (await food('offers').query({ cursor: offers.nextCursor }).expect(200)).body as FoodPage<{ offerId: string }>;
    expect(removedOffers.items).toEqual([{ offerId: offer.id, updatedAt: expect.any(String), deleted: true }]);

    // A transaction that starts first can commit after a later dependency change.
    const survivor = pending.id === milkLine.id ? flourLine : milkLine;
    const wroteLine = barrier();
    const mayCommit = barrier();
    const quantityUpdate = db.$transaction(async (tx) => {
      await tx.receiptItem.update({ where: { id: survivor.id }, data: { quantity: '3' } });
      wroteLine.release();
      await mayCommit.ready;
    }, { timeout: 15_000 });
    const merchantLabel = 'Renamed fixture grocer';
    let midSync: FoodPage<PurchaseChange>;
    try {
      await Promise.race([wroteLine.ready, quantityUpdate]);
      await db.merchant.update({ where: { id: merchant.id }, data: { name: merchantLabel } });
      midSync = (await food('purchases').query({ cursor: removed.nextCursor }).expect(200)).body as FoodPage<PurchaseChange>;
      expect(midSync.items).toEqual([expect.objectContaining({ lineId: survivor.id, quantity: '1.000', merchantLabel })]);
    } finally {
      mayCommit.release();
      await quantityUpdate;
    }
    const nextSync = (await food('purchases').query({ cursor: midSync.nextCursor }).expect(200)).body as FoodPage<PurchaseChange>;
    expect(nextSync.items).toEqual([expect.objectContaining({
      lineId: survivor.id,
      lineVersion: midSync.items[0].lineVersion + 1,
      quantity: '3.000',
      merchantLabel,
    })]);

    await setFoodCategory(category.id, false);
    const reclassified = (await food('catalogue').query({ cursor: catalogue.nextCursor }).expect(200)).body as FoodPage<{ productId: string }>;
    expect(reclassified.items).toHaveLength(2);
    for (const id of [milk.id, flour.id]) {
      expect(reclassified.items).toContainEqual({ productId: id, updatedAt: expect.any(String), deleted: true });
    }
    const withdrawn = (await food('purchases').query({ cursor: nextSync.nextCursor }).expect(200))
      .body as FoodPage<PurchaseChange>;
    expect(withdrawn.items).toEqual([{
      lineId: survivor.id,
      lineVersion: nextSync.items[0].lineVersion + 1,
      updatedAt: expect.any(String),
      deleted: true,
    }]);
    expect((await food('prices').query({ productId: milk.id }).expect(200)).body.items).toEqual([]);
  });
});
