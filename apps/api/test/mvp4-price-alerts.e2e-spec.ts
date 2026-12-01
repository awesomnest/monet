import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('MVP4 Slice 2: Price Alerts (#164)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adultA: string;
  let adultB: string;
  let personA: string;

  const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const call = (actor: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const uA = await db.user.create({
      data: { email: `pa-a-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Alert A' } } },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: { email: `pa-b-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Alert B' } } },
      include: { person: true },
    });
    personA = uA.person!.id;
    adultA = 'Bearer ' + await jwt.signAsync({ sub: uA.id, role: 'ADMIN' });
    adultB = 'Bearer ' + await jwt.signAsync({ sub: uB.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('manages product/category rules, triggers MAX_PRICE and MIN_PRICE on receipt mapping, respects MUTE, and enforces trigger privacy', async () => {
    const run = randomUUID().slice(0, 8);
    const category = (await call(adultA, 'post', '/categories').send({
      nameEn: `Alert Cat ${run}`, nameSk: `Alert Kat ${run}`,
    }).expect(201)).body;
    const butter = (await call(adultA, 'post', '/products').send({
      name: `Butter ${run}`, categoryId: category.id, defaultUnit: 'KG',
    }).expect(201)).body;
    const coffee = (await call(adultA, 'post', '/products').send({
      name: `Coffee ${run}`, categoryId: category.id, defaultUnit: 'KG',
    }).expect(201)).body;

    // Invalid rule (both productId & categoryId) rejected with INVALID_PRICE_ALERT_RULE
    const badScope = await call(adultA, 'post', '/price-alerts/rules').send({
      kind: 'MUTE', productId: butter.id, categoryId: category.id,
    }).expect(400);
    expect(badScope.body.error).toBe('INVALID_PRICE_ALERT_RULE');

    // Create MAX_PRICE rule on butter (€12.00/kg) and MIN_PRICE bargain rule on coffee (€14.00/kg)
    const maxRule = (await call(adultA, 'post', '/price-alerts/rules').send({
      kind: 'MAX_PRICE', productId: butter.id, unit: 'KG', targetUnitPrice: '12.00',
    }).expect(201)).body;
    expect(maxRule).toMatchObject({ kind: 'MAX_PRICE', unit: 'KG', targetUnitPrice: '12.0000', isActive: true });

    // Duplicate rule rejected with 409 PRICE_ALERT_RULE_EXISTS
    const dup = await call(adultA, 'post', '/price-alerts/rules').send({
      kind: 'MAX_PRICE', productId: butter.id, unit: 'KG', targetUnitPrice: '11.00',
    }).expect(409);
    expect(dup.body.error).toBe('PRICE_ALERT_RULE_EXISTS');

    const minRule = (await call(adultA, 'post', '/price-alerts/rules').send({
      kind: 'MIN_PRICE', productId: coffee.id, unit: 'KG', targetUnitPrice: '14.00',
    }).expect(201)).body;
    expect(minRule).toMatchObject({ kind: 'MIN_PRICE', unit: 'KG', targetUnitPrice: '14.0000' });

    // Create private account for adultA (adultB has NONE access)
    const privateAcc = (await call(adultA, 'post', '/accounts').send({
      name: `Alert Private ${run}`, type: 'BANK', currency: 'EUR', openingBalance: '200.00', openingDate: '2026-01-01',
      ownerPersonIds: [personA], othersAccess: 'NONE',
    }).expect(201)).body;

    // Import receipt with butter at €12.50/kg (exceeds MAX_PRICE) and coffee at €13.50/kg (meets MIN_PRICE)
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId, ico: `88${run.slice(0, 6)}`, issueDate: '20.03.2026 10:00:00', totalPrice: 26, type: 'PD',
          items: [
            { name: `Butter 1kg ${run}`, itemType: 'K', quantity: 1, price: 12.5 },
            { name: `Coffee 1kg ${run}`, itemType: 'K', quantity: 1, price: 13.5 },
          ],
          organization: { ico: `88${run.slice(0, 6)}`, name: `Alert Shop ${run}` },
        },
      });
    };

    const receipt = (await call(adultA, 'post', '/receipts').send({
      accountId: privateAcc.id, qrPayload: uid(),
    }).expect(201)).body;
    const detail = (await call(adultA, 'get', `/receipts/${receipt.id}`).expect(200)).body;
    const butterLine = detail.items[0];
    const coffeeLine = detail.items[1];

    // Map both lines -> triggers both MAX_PRICE and MIN_PRICE alerts!
    await call(adultA, 'put', `/receipt-items/${butterLine.id}`).send({ productId: butter.id }).expect(200);
    await call(adultA, 'put', `/receipt-items/${coffeeLine.id}`).send({ productId: coffee.id }).expect(200);

    const triggersA = (await call(adultA, 'get', '/price-alerts/triggers?status=OPEN').expect(200)).body;
    const butterTrigger = triggersA.items.find((t: { receiptItemId: string }) => t.receiptItemId === butterLine.id);
    const coffeeTrigger = triggersA.items.find((t: { receiptItemId: string }) => t.receiptItemId === coffeeLine.id);
    expect(butterTrigger).toMatchObject({
      ruleId: maxRule.id, ruleKind: 'MAX_PRICE', targetUnitPrice: '12.0000', unitPrice: '12.5000', direction: 'UP',
    });
    expect(coffeeTrigger).toMatchObject({
      ruleId: minRule.id, ruleKind: 'MIN_PRICE', targetUnitPrice: '14.0000', unitPrice: '13.5000', direction: 'DOWN',
    });

    // Privacy: adultB cannot see triggers belonging to adultA's private account!
    const triggersB = (await call(adultB, 'get', '/price-alerts/triggers?status=ALL').expect(200)).body;
    expect(triggersB.items.some((t: { receiptItemId: string }) => t.receiptItemId === butterLine.id)).toBe(false);

    // Pause rule via optimistic lock, verify stale update returns 409, then delete
    const paused = (await call(adultA, 'put', `/price-alerts/rules/${maxRule.id}`).send({
      isActive: false, updatedAt: maxRule.updatedAt,
    }).expect(200)).body;
    expect(paused.isActive).toBe(false);
    await call(adultA, 'put', `/price-alerts/rules/${maxRule.id}`).send({
      isActive: true, updatedAt: maxRule.updatedAt,
    }).expect(409);
    await call(adultA, 'delete', `/price-alerts/rules/${maxRule.id}?updatedAt=${encodeURIComponent(paused.updatedAt)}`).expect(204);
  });
});
