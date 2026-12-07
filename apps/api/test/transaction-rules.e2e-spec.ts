import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('Transaction auto-categorization rules (#22)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let otherAdult: string;
  let child: string;
  let accountId: string;
  let categoryId: string;
  let secondCategoryId: string;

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
      data: { email: `rules-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'RulesAdmin' } } },
      include: { person: true },
    });
    const adultUser = await db.user.create({
      data: { email: `rules-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'RulesAdult' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `rules-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'RulesChild' } } },
    });

    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    otherAdult = 'Bearer ' + await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });

    const account = await db.account.create({
      data: {
        name: `Rules Checking ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '1000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    accountId = account.id;

    const cats = await db.category.findMany({ where: { deletedAt: null }, take: 2, orderBy: { sortOrder: 'asc' } });
    categoryId = cats[0]!.id;
    secondCategoryId = cats[1]!.id;
  });

  afterAll(async () => app?.close());

  it('rejects CHILD access and enforces account write scope', async () => {
    await call(child, 'get', '/transaction-rules').expect(403);
    await call(otherAdult, 'post', '/transaction-rules')
      .send({ name: 'Unauthorized', accountId, field: 'DESCRIPTION', pattern: 'lidl', categoryId })
      .expect(404);
  });

  it('rejects unsafe regexes and rules without any action', async () => {
    await call(admin, 'post', '/transaction-rules')
      .send({ name: 'Bad regex', field: 'DESCRIPTION', matchMode: 'REGEX', pattern: '(a+)+$', categoryId })
      .expect(400);

    await call(admin, 'post', '/transaction-rules')
      .send({ name: 'No action', field: 'DESCRIPTION', pattern: 'lidl' })
      .expect(400);
  });

  it('supports CRUD, rule tester, CSV preview suggestions, and Remember rule on commit', async () => {
    const created = await call(admin, 'post', '/transaction-rules')
      .send({
        name: 'Lidl groceries',
        priority: 10,
        accountId,
        transactionType: 'EXPENSE',
        field: 'COUNTERPARTY',
        matchMode: 'CONTAINS',
        pattern: 'LIDL',
        categoryId,
        cleanDescription: 'Lidl shopping',
      })
      .expect(201);

    const ruleId = created.body.id as string;

    const listRes = await call(admin, 'get', '/transaction-rules').expect(200);
    expect(listRes.body.items.some((r: { id: string }) => r.id === ruleId)).toBe(true);

    const otherList = await call(otherAdult, 'get', '/transaction-rules').expect(200);
    expect(otherList.body.items.some((r: { id: string }) => r.id === ruleId)).toBe(false);

    const tested = await call(admin, 'post', '/transaction-rules/test')
      .send({ accountId, type: 'EXPENSE', counterparty: 'LIDL SLOVENSKO', description: 'Card payment' })
      .expect(200);
    expect(tested.body.match).toMatchObject({ ruleId, categoryId, cleanDescription: 'Lidl shopping' });

    const csv = [
      'Booking date;Amount;Currency;Partner name;Partner IBAN;Description;Balance',
      '2026-04-10;-24.50;EUR;LIDL SLOVENSKO;SK1111000000001111111111;POS payment;975.50',
      '2026-04-11;-15.00;EUR;SPOTIFY AB;SK2211000000002222222222;Monthly plan;960.50',
    ].join('\n');

    const preview = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/statement-imports/preview`)
      .set('Authorization', admin)
      .attach('file', Buffer.from(csv, 'utf8'), 'statement.csv')
      .expect(200);

    expect(preview.body.rows[0].counterparty).toBe('LIDL SLOVENSKO');
    expect(preview.body.rows[0].counterpartyIban).toBe('SK1111000000001111111111');
    expect(preview.body.rows[0].suggestedRule).toMatchObject({ ruleId, categoryId, cleanDescription: 'Lidl shopping' });
    expect(preview.body.rows[1].suggestedRule).toBeNull();

    const commit = await call(admin, 'post', `/accounts/${accountId}/statement-imports/commit`)
      .send({
        affectsBalance: true,
        rows: [
          {
            occurredOn: '2026-04-11',
            type: 'EXPENSE',
            amount: '15.00',
            description: 'SPOTIFY AB — Monthly plan',
            categoryId: secondCategoryId,
            rememberRule: {
              name: 'Spotify',
              field: 'COUNTERPARTY',
              matchMode: 'CONTAINS',
              pattern: 'SPOTIFY AB',
              accountScoped: false,
            },
          },
        ],
      })
      .expect(201);

    expect(commit.body.createdRuleIds).toHaveLength(1);

    const preview2 = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/statement-imports/preview`)
      .set('Authorization', admin)
      .attach('file', Buffer.from(csv, 'utf8'), 'statement.csv')
      .expect(200);
    // Row 2 is now MATCHED, so verify via /transaction-rules/test
    const spotifyTest = await call(admin, 'post', '/transaction-rules/test')
      .send({ accountId, type: 'EXPENSE', counterparty: 'SPOTIFY AB', description: 'Monthly plan' })
      .expect(200);
    expect(spotifyTest.body.match).toMatchObject({ categoryId: secondCategoryId });
    expect(preview2.body.rows[1].status).toBe('MATCHED');

    await call(admin, 'put', `/transaction-rules/${ruleId}`)
      .send({ priority: 5, isActive: false })
      .expect(200);

    await call(admin, 'delete', `/transaction-rules/${ruleId}`).expect(200);
  });
});
