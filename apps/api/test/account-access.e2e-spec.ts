import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('Account access through the household API', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let adult: string;
  let ownerId: string;
  let administratorId: string;
  let ownerPersonId: string;
  let administratorPersonId: string;
  const base = { currency: 'EUR', type: 'BANK', openingBalance: '100.00', openingDate: '2026-01-01' };
  const call = (actor: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const owner = await db.user.create({
      data: { email: 'access-owner@test.invalid', passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Privacy owner' } } },
      include: { person: true },
    });
    const administrator = await db.user.create({
      data: { email: 'access-admin@test.invalid', passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Other owner' } } },
      include: { person: true },
    });
    ownerId = owner.id;
    ownerPersonId = owner.person!.id;
    administratorId = administrator.id;
    administratorPersonId = administrator.person!.id;
    adult = 'Bearer ' + await jwt.signAsync({ sub: ownerId, role: 'ADULT' });
    admin = 'Bearer ' + await jwt.signAsync({ sub: administratorId, role: 'ADMIN' });
  });

  afterAll(async () => app?.close());

  it('enforces access on the ledger, receipt decisions, price history, reports, exports and audits', async () => {
    const secret = 'Full dollars account name';
    const make = (actor: string, data: object) => call(actor, 'post', '/accounts').send({ ...base, ...data }).expect(201);
    const privateUsd = (await make(adult, { name: secret, currency: 'USD', othersAccess: 'NONE', transferLabel: 'Send USD to Robin' })).body;
    const privateEur = (await make(adult, { name: 'Full euros account name', othersAccess: 'NONE', transferLabel: 'Send EUR to Robin' })).body;
    const shared = (await make(admin, { name: 'Shared ledger', ownerPersonIds: [ownerPersonId, administratorPersonId] })).body;
    expect(shared.ownerPersonIds).toEqual(expect.arrayContaining([ownerPersonId, administratorPersonId]));

    await call(admin, 'get', `/accounts/${privateUsd.id}`).expect(404);
    const { body: destinations } = await call(admin, 'get', '/accounts/transfer-destinations').expect(200);
    const target = destinations.find((entry: { name: string }) => entry.name === 'Send USD to Robin');
    expect(target.id).not.toBe(privateUsd.id);
    expect(target.currency).toBeNull();
    expect(JSON.stringify(destinations)).not.toContain(secret);

    const amount = { occurredOn: '2026-03-15', amount: '10.00', currency: 'EUR' };
    await call(admin, 'post', '/transactions/expense').send({ ...amount, accountId: privateEur.id }).expect(404);
    await call(admin, 'post', '/transactions/transfer').send({ ...amount, accountId: shared.id, toAccountId: privateUsd.id, toAmount: '13.00' }).expect(404);
    await call(admin, 'post', '/transactions/transfer').send({ ...amount, accountId: shared.id, toAccountId: target.id }).expect(400);
    const sent = (await call(admin, 'post', '/transactions/transfer').send({
      ...amount, accountId: shared.id, toAccountId: target.id, toAmount: '13.00', description: 'Private transfer metadata',
    }).expect(201)).body;
    expect(sent).toMatchObject({ redacted: true, direction: 'OUT', accountId: shared.id, currency: 'EUR', amount: '10.00' });
    expect(sent).not.toHaveProperty('toAccountId');
    expect(sent).not.toHaveProperty('description');

    const received = (await call(adult, 'post', '/transactions/transfer').send({
      accountId: privateUsd.id, toAccountId: shared.id, amount: '9.00', currency: 'USD', toAmount: '7.00', occurredOn: amount.occurredOn,
    }).expect(201)).body;
    expect(received.toAmount).toBe('7.00');
    const receiptSide = (await call(admin, 'get', `/transactions/${received.id}`).expect(200)).body;
    expect(receiptSide).toMatchObject({ direction: 'IN', accountId: shared.id, amount: '7.00', currency: 'EUR' });
    expect(receiptSide).not.toHaveProperty('exchangeRate');
    await call(admin, 'delete', `/transactions/${received.id}`).expect(404);
    const onlyPrivate = (await call(adult, 'post', '/transactions/transfer').send({
      ...amount, accountId: privateEur.id, toAccountId: privateUsd.id, toAmount: '12.00',
    }).expect(201)).body;
    await call(admin, 'get', `/transactions/${onlyPrivate.id}`).expect(404);
    const ledger = await call(admin, 'get', `/transactions?accountId=${shared.id}`).expect(200);
    const ledgerIds = ledger.body.items.map(({ id }: { id: string }) => id);
    expect(ledgerIds).toEqual(expect.arrayContaining([sent.id, received.id]));
    expect(ledgerIds).not.toContain(onlyPrivate.id);
    const csv = await call(admin, 'get', `/transactions/export?accountId=${shared.id}`).expect(200);
    expect(csv.text).toContain(sent.id);
    expect(csv.text).toContain('Private account');
    for (const value of [secret, privateUsd.id, 'Private transfer metadata', '13.00', onlyPrivate.id]) expect(csv.text).not.toContain(value);

    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON lookup');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({ returnValue: 0, receipt: {
        receiptId, ico: '67544201', issueDate: '15.03.2026 14:05:09', totalPrice: 5.10, type: 'PD',
        items: [{ name: 'Account privacy item', itemType: 'K', quantity: 1, price: 5.10 }],
        organization: { ico: '67544201', name: 'Private shop fixture' },
      } });
    };
    const qrPayload = 'O-ACCE5510412312340000000011110000';
    const receipt = (await call(adult, 'post', '/receipts').send({ accountId: privateEur.id, qrPayload }).expect(201)).body;
    const line = receipt.items[0].id;
    const decision = (await call(adult, 'get', `/inbox?receiptId=${receipt.id}`).expect(200)).body.items[0];
    await call(admin, 'get', `/receipts/${receipt.id}`).expect(404);
    await call(admin, 'get', `/receipt-items/${line}/classification`).expect(404);
    await call(admin, 'get', `/inbox/${decision.id}`).expect(404);
    const report = await call(admin, 'get', `/reports?from=2026-03-01&to=2026-03-31&accountId=${privateEur.id}`).expect(200);
    expect(report.body.totals.expenseEur).toBe('0.00');

    const category = (await call(adult, 'post', '/categories').send({
      nameEn: 'Account privacy budget fixture', nameSk: 'Súkromný rozpočet test',
    }).expect(201)).body.id;
    const product = (await call(adult, 'post', '/products').send({ name: 'Account privacy product', categoryId: category }).expect(201)).body;
    const preview = (await call(adult, 'get', `/receipt-items/${line}/classification`).expect(200)).body;
    await call(adult, 'post', `/receipt-items/${line}/classification`).send({ scope: 'SHOP', productId: product.id, revision: preview.revision }).expect(201);
    const budget = (await call(admin, 'post', '/budgets').send({ month: '2026-03', categoryId: category, limitEur: '20.00' }).expect(201)).body;
    const budgetFor = async () => (await call(admin, 'get', '/budgets?month=2026-03').expect(200)).body.items.find(({ id }: { id: string }) => id === budget.id);
    expect(await budgetFor()).toMatchObject({ spentEur: '0.00', remainingEur: '20.00' });
    expect((await call(admin, 'get', `/products/${product.id}/price-history`).expect(200)).body.total).toBe(0);
    const logs = await call(admin, 'get', `/audit-logs?entityId=${privateEur.id}`).expect(200);
    expect(logs.body.items[0]).toMatchObject({ before: null, after: null, entityId: null });

    const see = (await call(adult, 'put', `/accounts/${privateEur.id}`).send({ updatedAt: privateEur.updatedAt, othersAccess: 'SEE' }).expect(200)).body;
    await call(admin, 'get', `/accounts/${see.id}`).expect(200, { id: see.id, name: see.name, type: 'BANK', access: 'SEE' });
    const read = (await call(adult, 'put', `/accounts/${see.id}`).send({ updatedAt: see.updatedAt, othersAccess: 'READ' }).expect(200)).body;
    await call(admin, 'get', `/receipts/${receipt.id}`).expect(200);
    expect(await budgetFor()).toMatchObject({ spentEur: '5.10', remainingEur: '14.90' });
    const latest = (await call(adult, 'get', `/receipts/${receipt.id}`).expect(200)).body;
    await call(admin, 'put', `/receipts/${receipt.id}/payment`).send({ accountId: shared.id, beneficiaryId: null, updatedAt: latest.updatedAt }).expect(403);
    const sharedReceipt = (await call(admin, 'post', '/receipts').send({
      accountId: shared.id, qrPayload: 'O-ACCE5510412312340000000011110001',
    }).expect(201)).body;
    await call(admin, 'put', `/receipts/${sharedReceipt.id}/payment`).send({
      accountId: read.id, beneficiaryId: null, updatedAt: sharedReceipt.updatedAt,
    }).expect(403);
    await call(admin, 'put', `/accounts/${read.id}`).send({ updatedAt: read.updatedAt, name: 'Cannot rename' }).expect(403);
    await call(adult, 'put', `/accounts/${read.id}`).send({ updatedAt: read.updatedAt, othersAccess: 'WRITE' }).expect(200);
    await call(admin, 'post', '/transactions/expense').send({ ...amount, accountId: read.id }).expect(201);
  }, 20_000);

  it('recovers an orphan account without reading the private ledger', async () => {
    const owner = await db.user.create({
      data: { email: 'retired-owner@test.invalid', passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Retired owner' } } },
    });
    const token = 'Bearer ' + await app.get(JwtService).signAsync({ sub: owner.id, role: 'ADULT' });
    const { body: account } = await call(token, 'post', '/accounts').send({ ...base, name: 'Ownerless secret', othersAccess: 'NONE' }).expect(201);
    await call(admin, 'put', `/users/${owner.id}`).send({ isActive: false }).expect(200);
    const recovery = await call(admin, 'get', '/accounts/recovery').expect(200);
    expect(recovery.body.find(({ id }: { id: string }) => id === account.id)).not.toHaveProperty('name');
    await call(admin, 'post', `/accounts/${account.id}/recover`).send({ action: 'ASSIGN_OWNER', ownerPersonId: administratorPersonId, updatedAt: account.updatedAt }).expect(400);
    const archived = (await call(admin, 'post', `/accounts/${account.id}/recover`).send({
      action: 'ARCHIVE', updatedAt: account.updatedAt,
    }).expect(201)).body;
    await call(admin, 'get', `/accounts/${account.id}`).expect(404);
    await call(admin, 'post', `/accounts/${account.id}/recover`).send({ action: 'SHARE', updatedAt: account.updatedAt }).expect(409);
    const shared = (await call(admin, 'post', `/accounts/${account.id}/recover`).send({
      action: 'SHARE', updatedAt: archived.updatedAt,
    }).expect(201)).body;
    await call(admin, 'post', `/accounts/${account.id}/recover`).send({
      action: 'ASSIGN_OWNER', ownerPersonId: administratorPersonId, updatedAt: shared.updatedAt,
    }).expect(201);
    expect(await db.auditLog.count({ where: { entityId: account.id, action: 'account.recover', actorId: administratorId } })).toBe(3);
  });
});
