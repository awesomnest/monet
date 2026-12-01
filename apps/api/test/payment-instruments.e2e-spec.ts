import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

describe('Debit cards and payer tracking (Slice 2)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let adult: string;
  let child: string;
  let adminPersonId: string;
  let adultPersonId: string;
  let childPersonId: string;
  let adminUserId: string;
  let adultUserId: string;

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
      data: { email: `pi-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Dana' } } },
      include: { person: true },
    });
    const adultUser = await db.user.create({
      data: { email: `pi-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Tomas' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `pi-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Ema' } } },
      include: { person: true },
    });

    adminUserId = adminUser.id;
    adultUserId = adultUser.id;
    adminPersonId = adminUser.person!.id;
    adultPersonId = adultUser.person!.id;
    childPersonId = childUser.person!.id;
    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    adult = 'Bearer ' + await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });
  });

  afterAll(async () => app?.close());

  it('manages debit cards on bank accounts, enforces ownership, and posts joint-account expenses with payer', async () => {
    const joint = (await call(admin, 'post', '/accounts').send({
      name: 'Joint checking', type: 'BANK', currency: 'EUR', openingBalance: '200.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId, adultPersonId],
    }).expect(201)).body;
    const cash = (await call(admin, 'post', '/accounts').send({
      name: 'Cash wallet', type: 'CASH', currency: 'EUR', openingBalance: '0.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], othersAccess: 'WRITE',
    }).expect(201)).body;
    const otherBank = (await call(admin, 'post', '/accounts').send({
      name: 'Dana personal bank', type: 'BANK', currency: 'EUR', openingBalance: '100.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], othersAccess: 'WRITE',
    }).expect(201)).body;

    // Debit cards are allowed only on BANK accounts
    const nonBank = await call(admin, 'post', `/accounts/${cash.id}/payment-instruments`).send({
      label: 'Wallet card', kind: 'DEBIT_CARD',
    }).expect(400);
    expect(nonBank.body.error).toBe('BANK_ACCOUNT_REQUIRED');

    // Non-owner adult with WRITE access cannot create cards on someone else's bank account
    const notOwner = await call(adult, 'post', `/accounts/${otherBank.id}/payment-instruments`).send({
      label: 'Unauthorized card', kind: 'DEBIT_CARD',
    }).expect(403);
    expect(notOwner.body.error).toBe('ACCOUNT_OWNER_REQUIRED');

    // Both owners of the joint account can manage debit cards, including multi-holder cards
    const cardDana = (await call(admin, 'post', `/accounts/${joint.id}/payment-instruments`).send({
      label: 'Dana Visa', kind: 'DEBIT_CARD', holderPersonIds: [adminPersonId],
    }).expect(201)).body;
    const sharedCard = (await call(adult, 'post', `/accounts/${joint.id}/payment-instruments`).send({
      label: 'Shared Visa', kind: 'DEBIT_CARD', holderPersonIds: [adminPersonId, adultPersonId],
    }).expect(201)).body;
    expect(sharedCard.holderPersonIds).toEqual(expect.arrayContaining([adminPersonId, adultPersonId]));

    // Stale update conflicts with 409
    await call(admin, 'put', `/accounts/${joint.id}/payment-instruments/${cardDana.id}`).send({
      label: 'Stale edit', updatedAt: '2020-01-01T00:00:00.000Z',
    }).expect(409);

    // Accessible listing returns cards for readable accounts
    const allCards = (await call(adult, 'get', '/accounts/payment-instruments').expect(200)).body;
    expect(allCards.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([cardDana.id, sharedCard.id]));

    // €40 purchase charged via Dana's card reduces joint balance by €40 and keeps payer, recorder, beneficiary separate
    const expense = (await call(adult, 'post', '/transactions/expense').send({
      accountId: joint.id,
      paymentInstrumentId: cardDana.id,
      payerPersonId: adminPersonId,
      beneficiaryId: childPersonId,
      currency: 'EUR',
      amount: '40.00',
      occurredOn: '2026-03-10',
      description: 'Kids shoes',
    }).expect(201)).body;
    expect(expense).toMatchObject({
      accountId: joint.id,
      paymentInstrumentId: cardDana.id,
      paymentInstrumentLabel: 'Dana Visa',
      payerPersonId: adminPersonId,
      payerName: 'Dana',
      beneficiaryId: childPersonId,
      createdBy: adultUserId,
    });
    expect((await call(admin, 'get', `/accounts/${joint.id}`).expect(200)).body.balance).toBe('160.00');

    // Legacy account-only expense without card/payer still works
    await call(admin, 'post', '/transactions/expense').send({
      accountId: joint.id, currency: 'EUR', amount: '10.00', occurredOn: '2026-03-10',
    }).expect(201);
    expect((await call(admin, 'get', `/accounts/${joint.id}`).expect(200)).body.balance).toBe('150.00');

    // Cash withdrawal transfer (€100) + €40 cash purchase leaves €60 in wallet
    await call(admin, 'post', '/transactions/transfer').send({
      accountId: joint.id, toAccountId: cash.id, currency: 'EUR', amount: '100.00', occurredOn: '2026-03-11',
    }).expect(201);
    await call(admin, 'post', '/transactions/expense').send({
      accountId: cash.id, payerPersonId: adultPersonId, currency: 'EUR', amount: '40.00', occurredOn: '2026-03-11',
    }).expect(201);
    expect((await call(admin, 'get', `/accounts/${cash.id}`).expect(200)).body.balance).toBe('60.00');

    // Mismatched account + card pair is rejected
    const mismatch = await call(admin, 'post', '/transactions/expense').send({
      accountId: otherBank.id, paymentInstrumentId: cardDana.id, currency: 'EUR', amount: '5.00', occurredOn: '2026-03-12',
    }).expect(400);
    expect(mismatch.body.error).toBe('INVALID_PAYMENT_INSTRUMENT');

    // Card and payer are rejected on income and transfer
    await call(admin, 'post', '/transactions/income').send({
      accountId: joint.id, paymentInstrumentId: cardDana.id, currency: 'EUR', amount: '5.00', occurredOn: '2026-03-12',
    }).expect(400);
    await call(admin, 'post', '/transactions/transfer').send({
      accountId: joint.id, toAccountId: cash.id, payerPersonId: adminPersonId, currency: 'EUR', amount: '5.00', occurredOn: '2026-03-12',
    }).expect(400);

    // Templates support card + payer on EXPENSE
    const tpl = (await call(admin, 'post', '/transactions/templates').send({
      name: 'Shared groceries', type: 'EXPENSE', accountId: joint.id,
      paymentInstrumentId: sharedCard.id, payerPersonId: adultPersonId,
    }).expect(201)).body;
    expect(tpl).toMatchObject({ paymentInstrumentId: sharedCard.id, payerPersonId: adultPersonId });

    // Archiving a card blocks new expenses, while editing unrelated fields on an existing expense succeeds
    const archived = (await call(admin, 'put', `/accounts/${joint.id}/payment-instruments/${cardDana.id}`).send({
      archived: true, updatedAt: cardDana.updatedAt,
    }).expect(200)).body;
    expect(archived.archivedAt).toBeTruthy();

    const blockedNew = await call(admin, 'post', '/transactions/expense').send({
      accountId: joint.id, paymentInstrumentId: cardDana.id, currency: 'EUR', amount: '5.00', occurredOn: '2026-03-12',
    }).expect(400);
    expect(blockedNew.body.error).toBe('INVALID_PAYMENT_INSTRUMENT');

    const edited = (await call(admin, 'put', `/transactions/${expense.id}`).send({
      accountId: joint.id,
      paymentInstrumentId: cardDana.id,
      payerPersonId: adminPersonId,
      beneficiaryId: childPersonId,
      currency: 'EUR',
      amount: '42.00',
      occurredOn: '2026-03-10',
      description: 'Kids shoes adjusted',
      updatedAt: expense.updatedAt,
    }).expect(200)).body;
    expect(edited.paymentInstrumentId).toBe(cardDana.id);
    expect(edited.amount).toBe('42.00');
  });

  it('tracks debit card and payer across receipt import, retry, archival, payment correction, and child restrictions', async () => {
    const bank = (await call(admin, 'post', '/accounts').send({
      name: 'Receipt bank', type: 'BANK', currency: 'EUR', openingBalance: '300.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId, adultPersonId],
    }).expect(201)).body;
    const cardA = (await call(admin, 'post', `/accounts/${bank.id}/payment-instruments`).send({
      label: 'Card A', kind: 'DEBIT_CARD', holderPersonIds: [adminPersonId],
    }).expect(201)).body;
    const cardB = (await call(admin, 'post', `/accounts/${bank.id}/payment-instruments`).send({
      label: 'Card B', kind: 'DEBIT_CARD', holderPersonIds: [adultPersonId],
    }).expect(201)).body;

    let failLookup = false;
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (failLookup) return new Response('unavailable', { status: 503 });
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId,
          ico: '55112233',
          issueDate: '16.03.2026 11:00:00',
          totalPrice: 12.5,
          type: 'PD',
          items: [{ name: 'Bread', itemType: 'K', quantity: 1, price: 12.5 }],
          organization: { ico: '55112233', name: 'Bakery' },
        },
      });
    };

    // Receipt booked by adult recorder with admin as payer and child as beneficiary
    const firstUid = uid();
    const booked = (await call(adult, 'post', '/receipts').send({
      accountId: bank.id,
      paymentInstrumentId: cardA.id,
      payerPersonId: adminPersonId,
      beneficiaryId: childPersonId,
      qrPayload: firstUid,
    }).expect(201)).body;
    expect(booked).toMatchObject({
      status: 'NEEDS_REVIEW',
      accountId: bank.id,
      paymentInstrumentId: cardA.id,
      paymentInstrumentLabel: 'Card A',
      payerPersonId: adminPersonId,
      payerName: 'Dana',
      beneficiaryId: childPersonId,
    });
    const persistedReceipt = await db.receipt.findUniqueOrThrow({ where: { id: booked.id }, select: { importedBy: true } });
    expect(persistedReceipt.importedBy).toBe(adultUserId);
    const linkedTx = (await call(admin, 'get', `/transactions/${booked.transactionId}`).expect(200)).body;
    expect(linkedTx).toMatchObject({
      paymentInstrumentId: cardA.id,
      payerPersonId: adminPersonId,
      beneficiaryId: childPersonId,
      createdBy: adultUserId,
    });

    // Duplicate import leaves one expense
    const dup = (await call(admin, 'post', '/receipts').send({
      accountId: bank.id, paymentInstrumentId: cardA.id, qrPayload: firstUid,
    }).expect(201)).body;
    expect(dup.status).toBe('DUPLICATE');
    expect((await call(admin, 'get', `/accounts/${bank.id}`).expect(200)).body.balance).toBe('287.50');

    // Archiving Card A after booking: reprocessing keeps the original card & payer and single expense
    await call(admin, 'put', `/accounts/${bank.id}/payment-instruments/${cardA.id}`).send({
      archived: true, updatedAt: cardA.updatedAt,
    }).expect(200);
    const reprocessed = (await call(admin, 'post', `/receipts/${booked.id}/reprocess`).expect(200)).body;
    expect(reprocessed.paymentInstrumentId).toBe(cardA.id);
    expect(reprocessed.payerPersonId).toBe(adminPersonId);
    expect(reprocessed.transactionId).toBe(booked.transactionId);
    expect((await call(admin, 'get', `/accounts/${bank.id}`).expect(200)).body.balance).toBe('287.50');

    // Payment correction switches card & payer atomically on receipt and linked transaction
    const corrected = (await call(admin, 'put', `/receipts/${booked.id}/payment`).send({
      accountId: bank.id,
      paymentInstrumentId: cardB.id,
      payerPersonId: adultPersonId,
      beneficiaryId: childPersonId,
      updatedAt: reprocessed.updatedAt,
    }).expect(200)).body;
    expect(corrected).toMatchObject({ paymentInstrumentId: cardB.id, payerPersonId: adultPersonId });
    const updatedTx = (await call(admin, 'get', `/transactions/${booked.transactionId}`).expect(200)).body;
    expect(updatedTx).toMatchObject({ paymentInstrumentId: cardB.id, payerPersonId: adultPersonId });

    // Failed lookup retains card & payer and books cleanly on retry
    failLookup = true;
    const retryUid = uid();
    const failed = (await call(admin, 'post', '/receipts').send({
      accountId: bank.id, paymentInstrumentId: cardB.id, payerPersonId: adultPersonId, qrPayload: retryUid,
    }).expect(201)).body;
    expect(failed.status).toBe('FAILED');
    expect(failed.paymentInstrumentId).toBe(cardB.id);
    expect(failed.payerPersonId).toBe(adultPersonId);
    expect(failed.transactionId).toBeNull();

    failLookup = false;
    const retried = (await call(admin, 'post', `/receipts/${failed.id}/reprocess`).expect(200)).body;
    expect(retried.status).toBe('NEEDS_REVIEW');
    expect(retried.paymentInstrumentId).toBe(cardB.id);
    expect(retried.payerPersonId).toBe(adultPersonId);
    expect(retried.transactionId).toBeTruthy();

    // Failed lookup whose card is archived before retry falls back to ACCOUNT_REQUIRED instead of booking
    failLookup = true;
    const archivedRetryUid = uid();
    const failedBeforeArchive = (await call(admin, 'post', '/receipts').send({
      accountId: bank.id, paymentInstrumentId: cardB.id, payerPersonId: adultPersonId, qrPayload: archivedRetryUid,
    }).expect(201)).body;
    expect(failedBeforeArchive.status).toBe('FAILED');
    await call(admin, 'put', `/accounts/${bank.id}/payment-instruments/${cardB.id}`).send({
      archived: true, updatedAt: cardB.updatedAt,
    }).expect(200);
    failLookup = false;
    const unbookedAfterArchive = (await call(admin, 'post', `/receipts/${failedBeforeArchive.id}/reprocess`).expect(200)).body;
    expect(unbookedAfterArchive.accountId).toBeNull();
    expect(unbookedAfterArchive.paymentInstrumentId).toBeNull();
    expect(unbookedAfterArchive.transactionId).toBeNull();

    // CHILD cannot pass card or payer on receipt image upload
    const png = await QRCode.toBuffer(uid(), { scale: 6 });
    await request(app.getHttpServer())
      .post('/api/v1/receipts/image')
      .set('Authorization', child)
      .field('paymentInstrumentId', cardB.id)
      .attach('file', png, 'child.png')
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/receipts/image')
      .set('Authorization', child)
      .field('payerPersonId', adminPersonId)
      .attach('file', png, 'child-payer.png')
      .expect(400);

    // Person referenced only as cardholder or payer cannot be deleted (422 PERSON_HAS_DATA)
    const holderOnly = (await call(admin, 'post', '/persons').send({ name: 'Holder Only' }).expect(201)).body;
    const payerOnly = (await call(admin, 'post', '/persons').send({ name: 'Payer Only' }).expect(201)).body;
    await call(admin, 'post', `/accounts/${bank.id}/payment-instruments`).send({
      label: 'Holder Card', kind: 'DEBIT_CARD', holderPersonIds: [holderOnly.id],
    }).expect(201);
    await call(admin, 'post', '/transactions/expense').send({
      accountId: bank.id, payerPersonId: payerOnly.id, currency: 'EUR', amount: '3.00', occurredOn: '2026-03-17',
    }).expect(201);

    await call(admin, 'delete', `/persons/${holderOnly.id}`).expect(422);
    await call(admin, 'delete', `/persons/${payerOnly.id}`).expect(422);
    expect(adminUserId).toBeTruthy();
  });

  it('tracks shared and separate credit card statements, opening debt, receipt purchases, and statement repayments', async () => {
    const checking = (await call(admin, 'post', '/accounts').send({
      name: 'CC Checking', type: 'BANK', currency: 'EUR', openingBalance: '500.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId, adultPersonId],
    }).expect(201)).body;
    const sharedCredit = (await call(admin, 'post', '/accounts').send({
      name: 'Household Credit Statement', type: 'CREDIT_CARD', currency: 'EUR', openingBalance: '0.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId, adultPersonId],
    }).expect(201)).body;
    const separateCredit = (await call(admin, 'post', '/accounts').send({
      name: 'Personal Credit Statement', type: 'CREDIT_CARD', currency: 'EUR', openingBalance: '-120.00', openingDate: '2026-01-01',
      ownerPersonIds: [adminPersonId], othersAccess: 'WRITE',
    }).expect(201)).body;
    expect(separateCredit.balance).toBe('-120.00');

    // Card kind / account type enforcement
    const creditOnBank = await call(admin, 'post', `/accounts/${checking.id}/payment-instruments`).send({
      label: 'Wrong kind', kind: 'CREDIT_CARD',
    }).expect(400);
    expect(creditOnBank.body.error).toBe('CREDIT_CARD_ACCOUNT_REQUIRED');
    const debitOnCredit = await call(admin, 'post', `/accounts/${sharedCredit.id}/payment-instruments`).send({
      label: 'Wrong kind', kind: 'DEBIT_CARD',
    }).expect(400);
    expect(debitOnCredit.body.error).toBe('BANK_ACCOUNT_REQUIRED');

    // Two credit cards on one shared statement feed one liability balance
    const cardDana = (await call(admin, 'post', `/accounts/${sharedCredit.id}/payment-instruments`).send({
      label: 'Dana Mastercard', kind: 'CREDIT_CARD', holderPersonIds: [adminPersonId],
    }).expect(201)).body;
    const cardTomas = (await call(adult, 'post', `/accounts/${sharedCredit.id}/payment-instruments`).send({
      label: 'Tomas Mastercard', kind: 'CREDIT_CARD', holderPersonIds: [adultPersonId],
    }).expect(201)).body;

    // €25 manual expense on Dana's card + €15 EUR receipt on Tomas's card = €40 owed on shared statement
    await call(admin, 'post', '/transactions/expense').send({
      accountId: sharedCredit.id, paymentInstrumentId: cardDana.id, payerPersonId: adminPersonId,
      currency: 'EUR', amount: '25.00', occurredOn: '2026-04-05', description: 'Fuel',
    }).expect(201);

    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId,
          ico: '66778899',
          issueDate: '06.04.2026 09:30:00',
          totalPrice: 15,
          type: 'PD',
          items: [{ name: 'Coffee beans', itemType: 'K', quantity: 1, price: 15 }],
          organization: { ico: '66778899', name: 'Roastery' },
        },
      });
    };
    const ccReceipt = (await call(adult, 'post', '/receipts').send({
      accountId: sharedCredit.id, paymentInstrumentId: cardTomas.id, payerPersonId: adultPersonId, qrPayload: uid(),
    }).expect(201)).body;
    expect(ccReceipt.paymentInstrumentId).toBe(cardTomas.id);
    expect((await call(admin, 'get', `/accounts/${sharedCredit.id}`).expect(200)).body.balance).toBe('-40.00');
    expect((await call(admin, 'get', `/accounts/${separateCredit.id}`).expect(200)).body.balance).toBe('-120.00');

    // €40 statement payment transfer from checking to shared credit leaves €0.00 due and €460.00 in checking
    await call(admin, 'post', '/transactions/transfer').send({
      accountId: checking.id, toAccountId: sharedCredit.id, currency: 'EUR', amount: '40.00', occurredOn: '2026-04-10',
      description: 'Statement payment',
    }).expect(201);
    expect((await call(admin, 'get', `/accounts/${sharedCredit.id}`).expect(200)).body.balance).toBe('0.00');
    expect((await call(admin, 'get', `/accounts/${checking.id}`).expect(200)).body.balance).toBe('460.00');

    // Reports count the €40 purchases in expenseEur and exclude the €40 statement transfer from income & expense
    const report = (await call(admin, 'get', `/reports?from=2026-04-01&to=2026-04-30&accountId=${sharedCredit.id}`).expect(200)).body;
    expect(report.totals.expenseEur).toBe('40.00');
    expect(report.totals.incomeEur).toBe('0.00');
    const checkingReport = (await call(admin, 'get', `/reports?from=2026-04-01&to=2026-04-30&accountId=${checking.id}`).expect(200)).body;
    expect(checkingReport.totals.expenseEur).toBe('0.00');
    expect(checkingReport.totals.incomeEur).toBe('0.00');

    // Overpayment on separate credit statement turns negative debt into positive card credit
    await call(admin, 'post', '/transactions/transfer').send({
      accountId: checking.id, toAccountId: separateCredit.id, currency: 'EUR', amount: '130.00', occurredOn: '2026-04-12',
    }).expect(201);
    expect((await call(admin, 'get', `/accounts/${separateCredit.id}`).expect(200)).body.balance).toBe('10.00');
  });
});
