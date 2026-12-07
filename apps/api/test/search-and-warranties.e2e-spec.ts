import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('Global household search & item-level Warranty Vault (#25)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let otherAdult: string;
  let child: string;
  let privateAccountId: string;
  let receiptItemId: string;
  let uniqueToken: string;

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
    uniqueToken = `CoffeeMaker${run}`;

    const adminUser = await db.user.create({
      data: { email: `search-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'SearchAdmin' } } },
      include: { person: true },
    });
    const adultUser = await db.user.create({
      data: { email: `search-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'SearchAdult' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `search-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'SearchChild' } } },
    });

    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    otherAdult = 'Bearer ' + await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });

    const account = await db.account.create({
      data: {
        name: `Private Search ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '1000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    privateAccountId = account.id;

    await db.transaction.create({
      data: {
        type: 'EXPENSE',
        accountId: privateAccountId,
        amount: '199.00',
        currency: 'EUR',
        amountEur: '199.00',
        accountAmount: '199.00',
        occurredOn: new Date('2026-03-15'),
        description: `Bought ${uniqueToken}`,
        createdBy: adminUser.id,
      },
    });

    const merchant = await db.merchant.create({ data: { name: `ElectroShop ${run}` } });
    const receipt = await db.receipt.create({
      data: {
        uid: `O-${randomUUID().replaceAll('-', '').toUpperCase()}`,
        status: 'PROCESSED',
        accountId: privateAccountId,
        merchantId: merchant.id,
        occurredOn: new Date('2026-03-15'),
        totalAmount: '199.00',
        currency: 'EUR',
        importedBy: adminUser.id,
        items: {
          create: {
            position: 1,
            rawName: `${uniqueToken} Pro`,
            itemType: 'K',
            kind: 'ITEM',
            quantity: '1.000',
            totalPrice: '199.00',
          },
        },
      },
      include: { items: true },
    });
    receiptItemId = receipt.items[0]!.id;
  });

  afterAll(async () => app?.close());

  it('rejects CHILD access and isolates private accounts in global search and warranties', async () => {
    await call(child, 'get', `/search?q=${uniqueToken}`).expect(403);
    await call(child, 'get', '/warranties').expect(403);

    const adminSearch = await call(admin, 'get', `/search?q=${uniqueToken}`).expect(200);
    expect(adminSearch.body.transactions).toHaveLength(1);
    expect(adminSearch.body.receiptItems).toHaveLength(1);

    const otherSearch = await call(otherAdult, 'get', `/search?q=${uniqueToken}`).expect(200);
    expect(otherSearch.body.transactions).toHaveLength(0);
    expect(otherSearch.body.receiptItems).toHaveLength(0);
  });

  it('sets item-level warranty with auto-calculated expiry and lists it in Warranty Vault', async () => {
    await call(otherAdult, 'put', `/receipt-items/${receiptItemId}/warranty`)
      .send({ warrantyMonths: 24 })
      .expect(404);

    const updated = await call(admin, 'put', `/receipt-items/${receiptItemId}/warranty`)
      .send({ warrantyMonths: 24, warrantyNote: 'Extended 2y store warranty' })
      .expect(200);
    expect(updated.body.warrantyMonths).toBe(24);
    expect(updated.body.warrantyUntil).toBe('2028-03-15');

    const vault = await call(admin, 'get', '/warranties?status=active').expect(200);
    const entry = vault.body.items.find((i: { id: string }) => i.id === receiptItemId);
    expect(entry).toMatchObject({
      rawName: `${uniqueToken} Pro`,
      warrantyMonths: 24,
      warrantyUntil: '2028-03-15',
      warrantyNote: 'Extended 2y store warranty',
      status: 'ACTIVE',
    });

    const otherVault = await call(otherAdult, 'get', '/warranties').expect(200);
    expect(otherVault.body.items.some((i: { id: string }) => i.id === receiptItemId)).toBe(false);
  });
});
