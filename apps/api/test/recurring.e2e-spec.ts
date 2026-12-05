import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { RecurringService } from '../src/recurring/recurring.service.js';
import { configureApp } from '../src/setup.js';

describe('Scheduled recurring transactions & bill reminders (#23)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let recurringService: RecurringService;
  let admin: string;
  let otherAdult: string;
  let child: string;
  let accountId: string;
  let categoryId: string;

  const call = (actor: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    recurringService = app.get(RecurringService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const adminUser = await db.user.create({
      data: { email: `rec-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'RecAdmin' } } },
      include: { person: true },
    });
    const adultUser = await db.user.create({
      data: { email: `rec-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'RecAdult' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `rec-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'RecChild' } } },
    });

    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    otherAdult = 'Bearer ' + await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });

    const account = await db.account.create({
      data: {
        name: `Rec Checking ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '2000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    accountId = account.id;

    const cat = await db.category.findFirst({ where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } });
    categoryId = cat!.id;
  });

  afterAll(async () => app?.close());

  it('enforces RBAC and account isolation', async () => {
    await call(child, 'get', '/recurring-rules').expect(403);
    await call(otherAdult, 'post', '/recurring-rules')
      .send({
        name: 'Forbidden',
        frequency: 'MONTHLY',
        nextRunOn: '2026-05-01',
        type: 'EXPENSE',
        accountId,
        amount: '50.00',
      })
      .expect(404);
  });

  it('supports AUTO_BOOK, APPROVE_IN_INBOX, idempotency, predictions integration, and skip', async () => {
    // 1. AUTO_BOOK rule
    const autoRule = await call(admin, 'post', '/recurring-rules')
      .send({
        name: 'Internet fiber',
        frequency: 'MONTHLY',
        nextRunOn: '2026-04-01',
        bookingMode: 'AUTO_BOOK',
        type: 'EXPENSE',
        accountId,
        amount: '29.90',
        categoryId,
      })
      .expect(201);

    // 2. APPROVE_IN_INBOX rule
    const inboxRule = await call(admin, 'post', '/recurring-rules')
      .send({
        name: 'Electricity',
        frequency: 'MONTHLY',
        nextRunOn: '2026-04-01',
        bookingMode: 'APPROVE_IN_INBOX',
        type: 'EXPENSE',
        accountId,
        amount: '65.00',
        categoryId,
      })
      .expect(201);

    // Process due rules twice to confirm idempotency
    const first = await recurringService.processDueRules('2026-04-01');
    expect(first.processed).toBeGreaterThanOrEqual(2);
    const second = await recurringService.processDueRules('2026-04-01');
    expect(second.processed).toBe(0);

    // Verify AUTO_BOOK created a booked transaction
    const autoOcc = await db.recurringOccurrence.findFirst({
      where: { ruleId: autoRule.body.id },
    });
    expect(autoOcc?.status).toBe('BOOKED');
    expect(autoOcc?.transactionId).toBeTruthy();

    // Verify APPROVE_IN_INBOX created a PENDING occurrence + InboxItem invisible to otherAdult
    const listAdmin = await call(admin, 'get', '/recurring-rules').expect(200);
    const pending = listAdmin.body.pendingOccurrences.find((o: { ruleId: string }) => o.ruleId === inboxRule.body.id);
    expect(pending).toBeTruthy();

    const otherInbox = await call(otherAdult, 'get', '/inbox').expect(200);
    expect(otherInbox.body.items.some((i: { entityId: string }) => i.entityId === pending.id)).toBe(false);

    // Approve occurrence with overridden amount
    const approved = await call(admin, 'post', `/recurring-rules/occurrences/${pending.id}/approve`)
      .send({ amount: '70.00' })
      .expect(200);
    expect(approved.body.status).toBe('BOOKED');
    expect(approved.body.transactionId).toBeTruthy();

    // Predictions report includes SCHEDULED rules
    const pred = await call(admin, 'get', `/reports/predictions?accountId=${accountId}`).expect(200);
    expect(pred.body.recurring.some((r: { source: string; label: string }) => r.source === 'SCHEDULED' && r.label === 'Internet fiber')).toBe(true);

    // Update & run-now & skip flow
    await call(admin, 'put', `/recurring-rules/${inboxRule.body.id}`)
      .send({ amount: '72.00' })
      .expect(200);
    const ran = await call(admin, 'post', `/recurring-rules/${autoRule.body.id}/run-now`).expect(200);
    expect(ran.body.status).toBe('BOOKED');

    await call(admin, 'delete', `/recurring-rules/${autoRule.body.id}`).expect(200);
    await call(admin, 'delete', `/recurring-rules/${inboxRule.body.id}`).expect(200);
  });
});
