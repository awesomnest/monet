import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('Child pocket money & financial literacy mode (#27)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let childA: string;
  let childB: string;
  let childAPersonId: string;
  let parentBankId: string;
  let pocketAccountId: string;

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
      data: { email: `pm-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Parent' } } },
      include: { person: true },
    });
    const childAUser = await db.user.create({
      data: { email: `pm-childA-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Leo' } } },
      include: { person: true },
    });
    const childBUser = await db.user.create({
      data: { email: `pm-childB-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Mia' } } },
      include: { person: true },
    });

    childAPersonId = childAUser.person!.id;
    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    childA = 'Bearer ' + await jwt.signAsync({ sub: childAUser.id, role: 'CHILD' });
    childB = 'Bearer ' + await jwt.signAsync({ sub: childBUser.id, role: 'CHILD' });

    const parentBank = await db.account.create({
      data: {
        name: `Secret Parent Salary ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '10000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    parentBankId = parentBank.id;

    const pocketAcc = await db.account.create({
      data: {
        name: `Leo Piggy Bank ${run}`,
        type: 'SAVINGS',
        currency: 'EUR',
        openingBalance: '25.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'WRITE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    pocketAccountId = pocketAcc.id;

    // Transfer from parent's secret bank into child's pocket-money account
    await db.transaction.create({
      data: {
        type: 'TRANSFER',
        accountId: parentBankId,
        toAccountId: pocketAccountId,
        amount: '10.00',
        currency: 'EUR',
        amountEur: '10.00',
        accountAmount: '10.00',
        toAmount: '10.00',
        occurredOn: new Date('2026-04-01'),
        description: null,
        createdBy: adminUser.id,
      },
    });

    // Weekly allowance RecurringRule
    await db.recurringRule.create({
      data: {
        name: 'Weekly Allowance',
        frequency: 'WEEKLY',
        nextRunOn: new Date('2026-04-08'),
        type: 'TRANSFER',
        accountId: parentBankId,
        toAccountId: pocketAccountId,
        amount: '10.00',
        currency: 'EUR',
        createdBy: adminUser.id,
      },
    });
  });

  afterAll(async () => app?.close());

  it('enforces strict isolation for CHILD users and masks parent account names', async () => {
    // Parents cannot flag a BANK account as pocket money
    await call(admin, 'put', `/pocket-money/accounts/${parentBankId}`)
      .send({ isPocketMoney: true, ownerPersonId: childAPersonId })
      .expect(400);

    // Enable pocket money on Leo's SAVINGS account
    await call(admin, 'put', `/pocket-money/accounts/${pocketAccountId}`)
      .send({ isPocketMoney: true, ownerPersonId: childAPersonId })
      .expect(200);

    // CHILD still has zero access to household finance endpoints
    await call(childA, 'get', '/accounts').expect(403);
    await call(childA, 'get', '/transactions').expect(403);
    await call(childA, 'get', '/reports/net-worth').expect(403);
    await call(childA, 'get', '/savings-goals').expect(403);
    await call(childA, 'get', '/recurring-rules').expect(403);

    // Leo sees his pocket-money account, balance (25 + 10 = 35.00), masked transfer, and allowance schedule
    const summaryA = await call(childA, 'get', '/pocket-money/summary').expect(200);
    expect(summaryA.body.personName).toBe('Leo');
    expect(summaryA.body.accounts).toHaveLength(1);
    const acc = summaryA.body.accounts[0];
    expect(acc.balance).toBe('35.00');
    expect(acc.recentActivity[0]).toMatchObject({ direction: 'IN', amount: '10.00', label: 'Allowance' });
    expect(JSON.stringify(summaryA.body)).not.toContain('Secret Parent Salary');
    expect(acc.upcomingAllowances).toHaveLength(1);
    expect(acc.upcomingAllowances[0]).toMatchObject({ name: 'Weekly Allowance', amount: '10.00' });

    // Sibling Mia cannot see Leo's pocket money or create a goal on Leo's account
    const summaryB = await call(childB, 'get', '/pocket-money/summary').expect(200);
    expect(summaryB.body.accounts).toHaveLength(0);
    await call(childB, 'post', '/pocket-money/goals')
      .send({ accountId: pocketAccountId, name: 'Stolen goal', targetAmount: '50.00' })
      .expect(404);

    // Leo creates his own personal goal (audited)
    const goalRes = await call(childA, 'post', '/pocket-money/goals')
      .send({ accountId: pocketAccountId, name: 'New LEGO set', targetAmount: '80.00' })
      .expect(201);
    expect(goalRes.body).toMatchObject({ name: 'New LEGO set', targetAmount: '80.00', allocatedAmount: '0.00' });

    const audit = await db.auditLog.findFirst({
      where: { entityType: 'savings_goal', entityId: goalRes.body.id, action: 'pocket_money.goal.create' },
    });
    expect(audit).toBeTruthy();
  });
});
