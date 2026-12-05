import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('Savings goals / sinking funds (#24)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let otherAdult: string;
  let child: string;
  let savingsAccountId: string;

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
      data: { email: `goal-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'GoalAdmin' } } },
      include: { person: true },
    });
    const adultUser = await db.user.create({
      data: { email: `goal-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'GoalAdult' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `goal-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'GoalChild' } } },
    });

    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    otherAdult = 'Bearer ' + await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });

    const account = await db.account.create({
      data: {
        name: `Savings ${run}`,
        type: 'SAVINGS',
        currency: 'EUR',
        openingBalance: '5000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    savingsAccountId = account.id;
  });

  afterAll(async () => app?.close());

  it('enforces RBAC and account scoping', async () => {
    await call(child, 'get', '/savings-goals').expect(403);
    await call(otherAdult, 'post', '/savings-goals')
      .send({ accountId: savingsAccountId, name: 'Unauthorized', targetAmount: '1000.00' })
      .expect(404);
  });

  it('supports CRUD, virtual allocation, unallocated balance, and analytics runway separation', async () => {
    const vacation = await call(admin, 'post', '/savings-goals')
      .send({
        accountId: savingsAccountId,
        name: 'Summer Vacation',
        targetAmount: '2000.00',
        allocatedAmount: '800.00',
        targetDate: '2027-07-01',
        isEmergencyFund: false,
      })
      .expect(201);

    const emergency = await call(admin, 'post', '/savings-goals')
      .send({
        accountId: savingsAccountId,
        name: 'Emergency Fund',
        targetAmount: '6000.00',
        allocatedAmount: '3000.00',
        isEmergencyFund: true,
      })
      .expect(201);

    const allocated = await call(admin, 'post', `/savings-goals/${vacation.body.id}/allocate`)
      .send({ delta: '200.00' })
      .expect(200);
    expect(allocated.body.allocatedAmount).toBe('1000.00');
    expect(allocated.body.progressPct).toBe('50.0');

    const listed = await call(admin, 'get', '/savings-goals').expect(200);
    const summary = listed.body.accountSummaries.find((s: { accountId: string }) => s.accountId === savingsAccountId);
    expect(summary).toMatchObject({
      balance: '5000.00',
      totalAllocated: '4000.00',
      unallocatedBalance: '1000.00',
      overAllocated: false,
    });

    const analytics = await call(admin, 'get', '/reports/analytics?months=6').expect(200);
    expect(analytics.body.financialHealth.earmarkedGoalsEur).toBe('1000.00');
    expect(analytics.body.financialHealth.emergencyGoalEur).toBe('3000.00');
    expect(Number(analytics.body.financialHealth.unallocatedLiquidEur)).toBeGreaterThanOrEqual(4000);

    await call(admin, 'put', `/savings-goals/${vacation.body.id}`).send({ targetAmount: '2500.00' }).expect(200);
    await call(admin, 'delete', `/savings-goals/${vacation.body.id}`).expect(200);
    await call(admin, 'delete', `/savings-goals/${emergency.body.id}`).expect(200);
  });
});
