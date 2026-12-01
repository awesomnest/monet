import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('Bank statement CSV import (#157)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let reader: string;
  let adminPersonId: string;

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

    const adminUser = await db.user.create({
      data: { email: `csv-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'CsvOwner' } } },
      include: { person: true },
    });
    const readUser = await db.user.create({
      data: { email: `csv-read-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'CsvReader' } } },
      include: { person: true },
    });
    adminPersonId = adminUser.person!.id;
    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    reader = 'Bearer ' + await jwt.signAsync({ sub: readUser.id, role: 'ADULT' });
  });

  afterAll(async () => app?.close());

  it('previews SLSP George CSV, auto-matches an existing eKasa receipt without double-counting, commits new lines and reconciles closing balance', async () => {
    const bank = (await call(admin, 'post', '/accounts').send({
      name: 'SLSP Checking', type: 'BANK', currency: 'EUR', openingBalance: '1000.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], othersAccess: 'READ',
    }).expect(201)).body;
    const debitCard = (await call(admin, 'post', `/accounts/${bank.id}/payment-instruments`).send({
      label: 'SLSP Visa', kind: 'DEBIT_CARD', holderPersonIds: [adminPersonId],
    }).expect(201)).body;

    // Book one eKasa receipt on 2026-03-14 for €42.50 at Lidl
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId,
          ico: '35793783',
          issueDate: '14.03.2026 16:20:00',
          totalPrice: 42.5,
          type: 'PD',
          items: [{ name: 'Groceries', itemType: 'K', quantity: 1, price: 42.5 }],
          organization: { ico: '35793783', name: 'Lidl Slovenská republika' },
        },
      });
    };
    const receipt = (await call(admin, 'post', '/receipts').send({
      accountId: bank.id, paymentInstrumentId: debitCard.id, qrPayload: uid(),
    }).expect(201)).body;

    // SLSP George CSV contains: the booked Lidl receipt (posted 1 day later), a new salary income, and a new utility bill.
    // Bank closing balance is 2390.00 (1000 - 42.50 + 1500.00 - 65.00 = 2392.50 ledger => -2.50 bank fee adjustment!)
    const slspCsv = '\uFEFF' + [
      'Dátum zaúčtovania;Suma;Mena;Názov protistrany;Popis;Zostatok',
      '15.03.2026;-42,50;EUR;LIDL SLOVENSKO;Platba kartou;957,50',
      '16.03.2026;1 500,00;EUR;ACME s.r.o.;Mzda marec;2 457,50',
      '17.03.2026;-65,00;EUR;ZSE Energia;Elektrina;2 390,00',
    ].join('\r\n');

    // Read-only user cannot preview or commit statement imports
    await call(reader, 'post', `/accounts/${bank.id}/statement-imports/preview`)
      .attach('file', Buffer.from(slspCsv, 'utf8'), 'slsp.csv')
      .expect(403);

    // Preview detects SLSP_GEORGE, matches Lidl receipt, marks other 2 lines NEW, and detects closing balance
    const preview = (await call(admin, 'post', `/accounts/${bank.id}/statement-imports/preview`)
      .attach('file', Buffer.from(slspCsv, 'utf8'), 'slsp.csv')
      .expect(200)).body;

    expect(preview.detectedPreset).toBe('SLSP_GEORGE');
    expect(preview.summary).toMatchObject({ totalRows: 3, newCount: 2, matchedCount: 1, skippedCount: 0, currencyMismatchCount: 0 });
    expect(preview.rows[0]).toMatchObject({
      status: 'MATCHED',
      amount: '42.50',
      match: { transactionId: receipt.transactionId, receiptId: receipt.id, confidence: 'HIGH' },
    });
    expect(preview.rows[1]).toMatchObject({ status: 'NEW', type: 'INCOME', amount: '1500.00' });
    expect(preview.rows[2]).toMatchObject({ status: 'NEW', type: 'EXPENSE', amount: '65.00' });
    expect(preview.closingBalance).toMatchObject({ date: '2026-03-17', bankBalance: '2390.00' });

    // Commit only the 2 unmatched rows + reconcile closing balance
    const commit = (await call(admin, 'post', `/accounts/${bank.id}/statement-imports/commit`).send({
      affectsBalance: true,
      rows: [
        { occurredOn: '2026-03-16', type: 'INCOME', amount: '1500.00', description: 'ACME s.r.o. — Mzda marec' },
        {
          occurredOn: '2026-03-17', type: 'EXPENSE', amount: '65.00', description: 'ZSE Energia — Elektrina',
          paymentInstrumentId: debitCard.id, payerPersonId: adminPersonId,
        },
      ],
      reconcileBalance: { date: '2026-03-17', bankBalance: '2390.00' },
    }).expect(201)).body;

    expect(commit.importedCount).toBe(2);
    expect(commit.transactionIds).toHaveLength(2);
    expect(commit.adjustmentId).toBeTruthy();
    expect(commit.balance).toBe('2390.00');

    // Account balance matches bank closing balance and Lidl purchase was counted only once (42.50 + 65.00 = 107.50)
    expect((await call(admin, 'get', `/accounts/${bank.id}`).expect(200)).body.balance).toBe('2390.00');
    const report = (await call(admin, 'get', `/reports?from=2026-03-01&to=2026-03-31&accountId=${bank.id}`).expect(200)).body;
    expect(report.totals.expenseEur).toBe('107.50');
    expect(report.totals.incomeEur).toBe('1500.00');

    // Re-previewing the same CSV now matches ALL 3 rows so re-uploading never double-imports!
    const secondPreview = (await call(admin, 'post', `/accounts/${bank.id}/statement-imports/preview`)
      .attach('file', Buffer.from(slspCsv, 'utf8'), 'slsp.csv')
      .expect(200)).body;
    expect(secondPreview.summary).toMatchObject({ newCount: 0, matchedCount: 3 });
  });

  it('supports Revolut CSV preset, custom generic column mapping, and record-only imports', async () => {
    const revAccount = (await call(admin, 'post', '/accounts').send({
      name: 'Revolut EUR', type: 'BANK', currency: 'EUR', openingBalance: '200.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId],
    }).expect(201)).body;

    const revolutCsv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-04-01 09:00:00,2026-04-01 09:05:00,Bolt Ride,-8.40,0.00,EUR,COMPLETED,191.60',
      'CARD_PAYMENT,Current,2026-04-02 09:00:00,,Hotel Hold,-50.00,0.00,EUR,PENDING,141.60',
      'CARD_PAYMENT,Current,2026-04-03 10:00:00,2026-04-03 10:00:00,USD Charge,-10.00,0.00,USD,COMPLETED,131.60',
    ].join('\n');

    const revPreview = (await call(admin, 'post', `/accounts/${revAccount.id}/statement-imports/preview`)
      .attach('file', Buffer.from(revolutCsv, 'utf8'), 'revolut.csv')
      .expect(200)).body;

    expect(revPreview.detectedPreset).toBe('REVOLUT');
    expect(revPreview.summary).toMatchObject({ totalRows: 3, newCount: 1, skippedCount: 1, currencyMismatchCount: 1 });
    expect(revPreview.rows[0]).toMatchObject({ status: 'NEW', amount: '8.40', currencyMismatch: false });
    expect(revPreview.rows[1]).toMatchObject({ status: 'SKIPPED', skipReason: 'STATE_PENDING' });
    expect(revPreview.rows[2]).toMatchObject({ status: 'NEW', currency: 'USD', currencyMismatch: true });

    // Record-only commit does not change balance
    const recordOnly = (await call(admin, 'post', `/accounts/${revAccount.id}/statement-imports/commit`).send({
      affectsBalance: false,
      rows: [{ occurredOn: '2026-04-01', type: 'EXPENSE', amount: '8.40', description: 'Bolt Ride' }],
    }).expect(201)).body;
    expect(recordOnly.affectsBalance).toBe(false);
    expect(recordOnly.balance).toBe('200.00');

    // Custom generic mapping with separate Debit & Credit columns
    const customCsv = [
      'When|Memo|Out|In',
      '04.04.2026|Bakery|6,20|',
    ].join('\n').replaceAll('|', ';');

    const genericPreview = (await call(admin, 'post', `/accounts/${revAccount.id}/statement-imports/preview`)
      .field('preset', 'GENERIC')
      .field('mapping', JSON.stringify({ delimiter: ';', dateColumn: 0, descriptionColumn: 1, debitColumn: 2, creditColumn: 3 }))
      .attach('file', Buffer.from(customCsv, 'utf8'), 'custom.csv')
      .expect(200)).body;

    expect(genericPreview.detectedPreset).toBe('GENERIC');
    expect(genericPreview.rows[0]).toMatchObject({
      occurredOn: '2026-04-04',
      type: 'EXPENSE',
      amount: '6.20',
      description: 'Bakery',
    });

    // Empty CSV returns structured error code
    const emptyRes = await call(admin, 'post', `/accounts/${revAccount.id}/statement-imports/preview`)
      .attach('file', Buffer.from('Date,Amount\n', 'utf8'), 'empty.csv')
      .expect(400);
    expect(emptyRes.body.error).toBe('STATEMENT_EMPTY');
  });
});
