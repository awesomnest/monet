import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';
const PASSWORD = 'clubcard-test-password-1';
const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

describe('Tesco Clubcard & End-of-Receipt Discount Allocations (v0.4.0 Slice 1)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('auto-links inline discounts, supports proportional & manual lump-sum Tesco Clubcard splits, updates prices/reports/events, and enforces write access', async () => {
    const run = randomUUID().slice(0, 8);
    const adminEmail = `cc-admin-${run}@test.invalid`;
    const readerEmail = `cc-read-${run}@test.invalid`;

    const admin = await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash: await hashPassword(PASSWORD),
        role: 'ADMIN',
        person: { create: { name: `CC Admin ${run}` } },
      },
      include: { person: true },
    });
    const reader = await prisma.user.create({
      data: {
        email: readerEmail,
        passwordHash: await hashPassword(PASSWORD),
        role: 'ADULT',
        person: { create: { name: `CC Reader ${run}` } },
      },
      include: { person: true },
    });

    const http = request(app.getHttpServer());
    const adminLogin = await http.post(`${API}/auth/login`).send({ email: adminEmail, password: PASSWORD }).expect(200);
    const readerLogin = await http.post(`${API}/auth/login`).send({ email: readerEmail, password: PASSWORD }).expect(200);
    const adminAuth = { Authorization: `Bearer ${adminLogin.body.accessToken}` };
    const readerAuth = { Authorization: `Bearer ${readerLogin.body.accessToken}` };

    const accountRes = await http
      .post(`${API}/accounts`)
      .set(adminAuth)
      .send({
        name: `Tesco Account ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '100.00',
        openingDate: '2025-01-01',
        ownerPersonIds: [admin.person!.id],
        othersAccess: 'READ',
      })
      .expect(201);
    const account = accountRes.body as { id: string };
    expect(reader.id).toBeTruthy();

    const category = await prisma.category.create({
      data: { nameEn: `Groceries CC ${run}`, nameSk: `Potraviny CC ${run}` },
    });
    const butter = await prisma.product.create({
      data: { name: `Maslo CC ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });
    const coffee = await prisma.product.create({
      data: { name: `Kava CC ${run}`, categoryId: category.id, defaultUnit: 'KG' },
    });
    const event = await prisma.event.create({
      data: { name: `Vianoce CC ${run}` },
    });

    const ekasa = app.get(EkasaClient);
    const inlineUid = uid();
    const lumpUid = uid();
    ekasa.fetchFn = async (_url, init) => {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const { receiptId } = JSON.parse(bodyText) as { receiptId: string };
      if (receiptId === inlineUid) {
        return Response.json({
          returnValue: 0,
          receipt: {
            receiptId,
            ico: '31322832',
            issueDate: '10.04.2026 11:00:00',
            totalPrice: 4.18,
            type: 'PD',
            items: [
              { name: 'Maslo 250g', itemType: 'K', quantity: 1, price: 3.49 },
              { name: 'Clubcard zľava', itemType: 'Z', quantity: 1, price: -1.20 },
              { name: 'Chlieb 500g', itemType: 'K', quantity: 1, price: 1.89 },
            ],
            organization: { ico: '31322832', name: 'TESCO STORES SR' },
          },
        });
      }
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId,
          ico: '31322832',
          issueDate: '12.04.2026 15:30:00',
          totalPrice: 7.28,
          type: 'PD',
          items: [
            { name: 'Maslo 250g', itemType: 'K', quantity: 1, price: 3.49 },
            { name: 'Kava 250g', itemType: 'K', quantity: 1, price: 6.99 },
            { name: 'Clubcard zľava', itemType: 'Z', quantity: 1, price: -3.20 },
          ],
          organization: { ico: '31322832', name: 'TESCO STORES SR' },
        },
      });
    };

    // 1. Inline Clubcard discount auto-links to Maslo immediately on import
    const inlineImport = await http
      .post(`${API}/receipts`)
      .set(adminAuth)
      .send({ accountId: account.id, qrPayload: inlineUid })
      .expect(201);
    const inlineDetail = await http.get(`${API}/receipts/${inlineImport.body.id}`).set(adminAuth).expect(200);
    const inlineButter = inlineDetail.body.items[0];
    const inlineDiscount = inlineDetail.body.items[1];
    expect(inlineButter.allocatedDiscountTotal).toBe('1.20');
    expect(inlineButter.netTotalPrice).toBe('2.29');
    expect(inlineDiscount.unallocatedDiscountTotal).toBe('0.00');
    expect(inlineDiscount.discountAllocations).toHaveLength(1);
    expect(inlineDiscount.discountAllocations[0].source).toBe('AUTO_INLINE');

    // 2. Trailing lump-sum Tesco Clubcard discount stays unallocated for user choice
    const lumpImport = await http
      .post(`${API}/receipts`)
      .set(adminAuth)
      .send({ accountId: account.id, qrPayload: lumpUid })
      .expect(201);
    const lumpDetail = await http.get(`${API}/receipts/${lumpImport.body.id}`).set(adminAuth).expect(200);
    const lumpButter = lumpDetail.body.items[0];
    const lumpCoffee = lumpDetail.body.items[1];
    const lumpDiscount = lumpDetail.body.items[2];
    expect(lumpDiscount.isTrailingLumpSum).toBe(true);
    expect(lumpDiscount.unallocatedDiscountTotal).toBe('3.20');
    expect(lumpDiscount.discountAllocations).toEqual([]);

    // Map both items to products and assign Maslo to the Event
    await http
      .put(`${API}/receipt-items/${lumpButter.id}`)
      .set(adminAuth)
      .send({ productId: butter.id, eventId: event.id })
      .expect(200);
    await http
      .put(`${API}/receipt-items/${lumpCoffee.id}`)
      .set(adminAuth)
      .send({ productId: coffee.id })
      .expect(200);

    // READ-only user cannot modify discount allocations (403)
    await http
      .post(`${API}/receipts/${lumpImport.body.id}/discounts/${lumpDiscount.id}/allocate-proportional`)
      .set(readerAuth)
      .send({})
      .expect(403);

    // 3. 1-click proportional split conserves exact cents (3.20 across 3.49 + 6.99)
    const propRes = await http
      .post(`${API}/receipts/${lumpImport.body.id}/discounts/${lumpDiscount.id}/allocate-proportional`)
      .set(adminAuth)
      .send({})
      .expect(200);
    const propDiscount = propRes.body.items.find((i: { id: string }) => i.id === lumpDiscount.id);
    expect(propDiscount.unallocatedDiscountTotal).toBe('0.00');
    expect(propDiscount.allocatedOutTotal).toBe('3.20');

    // 4. Manual exact per-item split: Maslo -1.20 (net 2.29), Kava -2.00 (net 4.99)
    const manualRes = await http
      .put(`${API}/receipts/${lumpImport.body.id}/discounts/${lumpDiscount.id}/allocations`)
      .set(adminAuth)
      .send({
        allocations: [
          { targetItemId: lumpButter.id, amount: '1.20' },
          { targetItemId: lumpCoffee.id, amount: '2.00' },
        ],
      })
      .expect(200);
    const manualButter = manualRes.body.items.find((i: { id: string }) => i.id === lumpButter.id);
    const manualCoffee = manualRes.body.items.find((i: { id: string }) => i.id === lumpCoffee.id);
    expect(manualButter.totalPrice).toBe('3.49'); // Raw eKasa printed price untouched!
    expect(manualButter.netTotalPrice).toBe('2.29');
    expect(manualCoffee.netTotalPrice).toBe('4.99');

    // Product Price History shows true post-Clubcard net price (2.29 EUR / 0.25kg = 9.1600 EUR/kg)
    const priceHist = await http.get(`${API}/products/${butter.id}/price-history`).set(adminAuth).expect(200);
    expect(priceHist.body.items[0].shelfUnitPrice).toBe('2.2900');
    expect(priceHist.body.items[0].normalizedUnitPrice).toBe('9.1600');

    // Reports reflect exact net category spend (2.29 + 4.99 = 7.28) with zero uncategorized discount leak
    const report = await http
      .get(`${API}/reports`)
      .set(adminAuth)
      .query({ from: '2026-04-12', to: '2026-04-12', accountId: account.id })
      .expect(200);
    expect(report.body.totals.expenseEur).toBe('7.28');
    const catRow = report.body.breakdowns.category.find((c: { id: string | null }) => c.id === category.id);
    expect(catRow.expenseEur).toBe('7.28');

    // Event spend reflects net post-Clubcard Maslo cost (2.29 instead of 3.49)
    const evDetail = await http.get(`${API}/events/${event.id}`).set(adminAuth).expect(200);
    expect(evDetail.body.spentAmount).toBe('2.29');

    // 5. Clear allocations restores pre-discount price
    const cleared = await http
      .delete(`${API}/receipts/${lumpImport.body.id}/discounts/${lumpDiscount.id}/allocations`)
      .set(adminAuth)
      .expect(200);
    expect(cleared.body.items.find((i: { id: string }) => i.id === lumpDiscount.id).unallocatedDiscountTotal).toBe('3.20');
    const histAfterClear = await http.get(`${API}/products/${butter.id}/price-history`).set(adminAuth).expect(200);
    expect(histAfterClear.body.items[0].shelfUnitPrice).toBe('3.4900');
  });
});
