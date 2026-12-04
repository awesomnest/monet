import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { ExchangeRatesService } from '../src/exchange-rates/exchange-rates.service.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { RedisService } from '../src/redis/redis.module.js';
import { configureApp } from '../src/setup.js';

/**
 * Phase 1 integration tests: users, accounts, categories and manual transactions against the
 * real database (throwaway schema, see test/global-setup.ts).
 */
const RUN = `p1${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;
const API = '/api/v1';

describe('MONET API phase 1 (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let admin: string;
  let adult: string;
  let child: string;

  let ipCounter = 0;
  const nextIp = () => `10.${(ipCounter++ % 200) + 20}.${Date.now() % 250}.${(ipCounter * 7) % 250}`;
  const login = (e: string, password = PASSWORD) =>
    request(server).post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: e, password });
  const token = async (e: string) => (await login(e).expect(200)).body.accessToken as string;

  const as = (t: string) => ({
    get: (url: string) => request(server).get(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    post: (url: string) => request(server).post(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    put: (url: string) => request(server).put(`${API}${url}`).set('Authorization', `Bearer ${t}`),
    del: (url: string) => request(server).delete(`${API}${url}`).set('Authorization', `Bearer ${t}`),
  });

  const newAccount = async (name: string, currency = 'EUR', openingBalance = '100.00', openingDate = '2026-01-01') => {
    const res = await as(adult).post('/accounts').send({ name: `${name} ${RUN}`, type: 'BANK', currency, openingBalance, openingDate }).expect(201);
    return res.body as { id: string; balance: string; updatedAt: string };
  };
  const balanceOf = async (id: string) => (await as(adult).get(`/accounts/${id}`).expect(200)).body.balance as string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    (app as unknown as { set(k: string, v: unknown): void }).set('trust proxy', true);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);

    const passwordHash = await hashPassword(PASSWORD);
    await prisma.user.createMany({
      data: [
        { email: email('admin'), passwordHash, role: 'ADMIN' },
        { email: email('adult'), passwordHash, role: 'ADULT' },
        { email: email('child'), passwordHash, role: 'CHILD' },
      ],
    });
    admin = await token(email('admin'));
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
    await prisma.person.create({ data: { name: `Account owner ${RUN}`, userId: owner.id } });
    adult = await token(email('adult'));
    child = await token(email('child'));
  });

  afterAll(async () => {
    const keys = await redis.client.keys('login:fail:*');
    if (keys.length) await redis.client.del(...keys);
    await app.close();
  });

  it('reconciles an end-of-day balance and keeps historical spending in reports', async () => {
    const account = (await as(adult).post('/accounts').send({
      name: `Reconcile ${RUN}`, type: 'BANK', currency: 'EUR', openingDate: '2026-01-10',
      openingBalance: '100.00', defaultAffectsBalance: false,
    }).expect(201)).body;
    const post = (type: 'income' | 'expense', occurredOn: string, amount: string, affectsBalance?: boolean) =>
      as(adult).post(`/transactions/${type}`).send({ occurredOn, amount, affectsBalance, accountId: account.id, currency: 'EUR' }).expect(201);
    expect((await post('expense', '2026-01-10', '30.00')).body.affectsBalance).toBe(false);
    await post('expense', '2026-01-09', '15.00', true);
    await post('income', '2026-01-11', '20.00', true);
    await post('income', '2026-01-20', '5.00', true);
    expect(await balanceOf(account.id)).toBe('125.00');
    const preview = (date: string) => as(adult).get(`/accounts/${account.id}/balance-preview?date=${date}&bankBalance=150.00`);
    await preview('2026-01-09').expect(400);
    const { body: first } = await preview('2026-01-11').expect(200);
    expect(first).toMatchObject({ ledgerBalance: '120.00', difference: '30.00' });
    await post('expense', '2026-01-11', '2.00', true);
    const confirm = (expectedBalance: string) => as(adult).post(`/accounts/${account.id}/reconcile`).send({
      date: '2026-01-11', bankBalance: '150.00', expectedBalance,
    });
    await confirm(first.ledgerBalance).expect(409);
    const { body: refreshed } = await preview('2026-01-11').expect(200);
    expect(refreshed).toMatchObject({ ledgerBalance: '118.00', difference: '32.00' });
    const { body: adjustment } = await confirm(refreshed.ledgerBalance).expect(201);
    expect(adjustment.difference).toBe('32.00');
    expect((await confirm(refreshed.ledgerBalance).expect(201)).body.id).toBeNull();
    expect(await balanceOf(account.id)).toBe('155.00');
    expect((await as(adult).get(`/accounts/${account.id}/adjustments`).expect(200)).body).toHaveLength(1);
    await as(adult).put(`/accounts/${account.id}`).send({ openingBalance: '1.00', updatedAt: account.updatedAt }).expect(409);

    const report = `/reports?accountId=${account.id}&from=2026-01-01&to=2026-01-31`;
    const { body } = await as(adult).get(report).expect(200);
    expect(body.totals).toEqual({ incomeEur: '25.00', expenseEur: '47.00' });
    expect(body.breakdowns.balanceImpact).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'RECORD_ONLY', expenseEur: '30.00' }),
    ]));
    expect((await as(adult).get(report + '&balanceImpact=RECORD_ONLY').expect(200)).body.totals.expenseEur).toBe('30.00');
  });

  describe('role guard', () => {
    it('requires a token everywhere', async () => {
      for (const url of ['/users', '/persons', '/accounts', '/categories', '/transactions']) {
        await request(server).get(`${API}${url}`).expect(401);
      }
    });

    it('keeps ADULT out of user management but lets them read persons', async () => {
      await as(adult).get('/users').expect(403);
      await as(adult).post('/users').send({ email: email('x'), password: PASSWORD, role: 'ADULT' }).expect(403);
      await as(adult).get('/persons').expect(200);
      await as(adult).post('/persons').send({ name: 'Nope' }).expect(403);
    });

    it('keeps CHILD out of accounts, transactions, categories and persons', async () => {
      for (const url of ['/accounts', '/transactions', '/categories', '/persons', '/users']) {
        await as(child).get(url).expect(403);
      }
    });
  });

  describe('users (ADMIN)', () => {
    it('creates a user with a person, forces a password change and never returns the hash', async () => {
      const res = await as(admin)
        .post('/users')
        .send({ email: email('New.User'), password: 'temporary-password-1', role: 'ADULT', personName: 'New User' })
        .expect(201);
      expect(res.body.mustChangePassword).toBe(true);
      expect(res.body.email).toBe(email('new.user'));
      expect(res.body.person.name).toBe('New User');
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/i);

      const me = await login(email('new.user'), 'temporary-password-1').expect(200);
      expect(me.body.user.mustChangePassword).toBe(true);
    });

    it('keeps a user with a temporary password out of everything except the password endpoints', async () => {
      await as(admin).post('/users').send({ email: email('temp'), password: 'temporary-password-1', role: 'ADULT' }).expect(201);
      const first = await login(email('temp'), 'temporary-password-1').expect(200);
      const t = as(first.body.accessToken);
      await t.get('/accounts').expect(403);
      await t.get('/transactions').expect(403);
      await t.get('/persons').expect(403);
      await t.get('/auth/me').expect(200);

      // A refreshed token carries the same restriction.
      const cookie = (first.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('monet_refresh='))!.split(';')[0]!;
      const refreshed = await request(server).post(`${API}/auth/refresh`).set('Cookie', cookie).expect(200);
      await as(refreshed.body.accessToken).get('/accounts').expect(403);

      await as(refreshed.body.accessToken)
        .post('/auth/password')
        .send({ currentPassword: 'temporary-password-1', newPassword: 'my-own-new-password-3' })
        .expect(204);
      const after = await login(email('temp'), 'my-own-new-password-3').expect(200);
      expect(after.body.user.mustChangePassword).toBe(false);
      await as(after.body.accessToken).get('/accounts').expect(200);
    });

    it('rejects a duplicate email with 409 and a short password with 400', async () => {
      await as(admin).post('/users').send({ email: email('adult'), password: 'temporary-password-1', role: 'ADULT' }).expect(409);
      await as(admin).post('/users').send({ email: email('short'), password: 'short', role: 'ADULT' }).expect(400);
    });

    it('revokes the sessions of a deactivated user', async () => {
      const created = await as(admin)
        .post('/users')
        .send({ email: email('leaver'), password: 'temporary-password-1', role: 'ADULT' })
        .expect(201);
      const first = await login(email('leaver'), 'temporary-password-1').expect(200);
      const cookie = (first.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('monet_refresh='))!.split(';')[0]!;

      await as(admin).put(`/users/${created.body.id}`).send({ isActive: false }).expect(200);

      await request(server).post(`${API}/auth/refresh`).set('Cookie', cookie).expect(401);
      await login(email('leaver'), 'temporary-password-1').expect(401);
    });

    it('sets a temporary password, which must be changed again', async () => {
      const created = await as(admin)
        .post('/users')
        .send({ email: email('forgot'), password: 'temporary-password-1', role: 'ADULT' })
        .expect(201);
      await as(admin).post(`/users/${created.body.id}/password`).send({ password: 'another-temp-password-2' }).expect(204);
      await login(email('forgot'), 'temporary-password-1').expect(401);
      const res = await login(email('forgot'), 'another-temp-password-2').expect(200);
      expect(res.body.user.mustChangePassword).toBe(true);
    });

    it('never lets the last active ADMIN be demoted or deactivated', async () => {
      // Other test files create admins in the same schema. Park them for this test only.
      const others = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true, email: { not: email('admin') } }, select: { id: true } });
      await prisma.user.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { isActive: false } });
      try {
        const me = await prisma.user.findUniqueOrThrow({ where: { email: email('admin') } });
        await as(admin).put(`/users/${me.id}`).send({ isActive: false }).expect(409);
        await as(admin).put(`/users/${me.id}`).send({ role: 'ADULT' }).expect(409);
        // With a second admin the same change is allowed.
        const second = await as(admin)
          .post('/users')
          .send({ email: email('admin2'), password: 'temporary-password-1', role: 'ADMIN' })
          .expect(201);
        await as(admin).put(`/users/${me.id}`).send({ role: 'ADULT' }).expect(200);
        await prisma.user.update({ where: { id: me.id }, data: { role: 'ADMIN' } });
        await prisma.user.update({ where: { id: second.body.id }, data: { isActive: false } });
      } finally {
        await prisma.user.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { isActive: true } });
      }
    });

    it('manages persons and writes audit rows', async () => {
      const created = await as(admin).post('/persons').send({ name: `Kid ${RUN}` }).expect(201);
      await as(admin).put(`/persons/${created.body.id}`).send({ isActive: false }).expect(200);
      const rows = await prisma.auditLog.findMany({ where: { entityType: 'person', entityId: created.body.id } });
      expect(rows.map((r) => r.action).sort()).toEqual(['person.create', 'person.update']);
    });
  });

  describe('categories', () => {
    it('serves the seeded tree', async () => {
      const res = await as(adult).get('/categories').expect(200);
      expect(res.body.length).toBeGreaterThanOrEqual(40);
      const food = res.body.find((c: { nameSk: string }) => c.nameSk === 'Potraviny');
      const dairy = res.body.find((c: { nameSk: string }) => c.nameSk === 'Mliečne výrobky');
      const cheese = res.body.find((c: { nameSk: string }) => c.nameSk === 'Syry');
      expect(food).toBeTruthy();
      expect(dairy?.parentId).toBe(food.id);
      expect(cheese?.parentId).toBe(dairy.id);
    });

    it('lets adults create and admins move and rename categories within the tree limits', async () => {
      const names = { nameSk: 'Kategória', nameEn: 'Category' };
      await as(child).post('/categories').send(names).expect(403);
      await as(adult).post('/categories').send({ ...names, nameSk: '  ' }).expect(400);
      const { body: root } = await as(adult).post('/categories').send(names).expect(201);
      const { body: branch } = await as(adult).post('/categories').send({ ...names, parentId: root.id }).expect(201);
      const { body: leaf } = await as(adult).post('/categories').send({ ...names, parentId: branch.id }).expect(201);
      const levelFour = await as(adult).post('/categories').send({ ...names, parentId: leaf.id }).expect(400);
      expect(levelFour.body.error).toBe('CATEGORY_DEPTH_EXCEEDED');

      const cycle = await as(admin).put(`/categories/${root.id}`).send({ parentId: leaf.id, updatedAt: root.updatedAt }).expect(409);
      expect(cycle.body.error).toBe('CATEGORY_CYCLE');
      const hasChildren = await as(admin).del(`/categories/${branch.id}`).expect(409);
      expect(hasChildren.body.error).toBe('CATEGORY_HAS_CHILDREN');
      const moved = await as(admin).put(`/categories/${branch.id}`)
        .send({ parentId: null, nameSk: ' Presunutá ', nameEn: 'Moved', updatedAt: branch.updatedAt }).expect(200);
      expect(moved.body).toMatchObject({ parentId: null, nameSk: 'Presunutá', nameEn: 'Moved' });
      await as(admin).put(`/categories/${branch.id}`).send({ ...names, updatedAt: branch.updatedAt }).expect(409);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: branch.id, action: 'category.update' } });
      expect(audit.before).toMatchObject({ parentId: root.id });
      expect(audit.after).toMatchObject({ parentId: null, nameEn: 'Moved' });
    });

    it('serialises reciprocal moves and rejects one before it can create a cycle', async () => {
      const names = { nameSk: 'Súbežná zmena', nameEn: 'Concurrent move' };
      const { body: first } = await as(adult).post('/categories').send(names).expect(201);
      const { body: second } = await as(adult).post('/categories').send(names).expect(201);
      const responses = await Promise.all([
        as(adult).put(`/categories/${first.id}`).send({ parentId: second.id, updatedAt: first.updatedAt }),
        as(adult).put(`/categories/${second.id}`).send({ parentId: first.id, updatedAt: second.updatedAt }),
      ]);
      expect(responses.map((res) => res.status).sort((a, b) => a - b)).toEqual([200, 409]);
      expect(responses.find((res) => res.status === 409)?.body.error).toBe('CATEGORY_CYCLE');
    });

    it('soft-deletes categories, preserves historic references and refuses new assignments', async () => {
      const { body: category } = await as(adult).post('/categories').send({ nameSk: 'História', nameEn: 'History' }).expect(201);
      const account = await newAccount('Historic category');
      const booking = { accountId: account.id, amount: '5.00', currency: 'EUR', occurredOn: '2026-02-01', categoryId: category.id };
      const { body: item } = await as(adult).post('/transactions/expense').send(booking).expect(201);
      const { body: product } = await as(adult).post('/products').send({ name: 'Historic product', categoryId: category.id }).expect(201);

      await as(child).del(`/categories/${category.id}`).expect(403);
      await as(adult).del(`/categories/${category.id}`).expect(204);
      const active = await as(adult).get('/categories?includeDeleted=false').expect(200);
      const history = await as(adult).get('/categories?includeDeleted=true').expect(200);
      expect(active.body).not.toContainEqual(expect.objectContaining({ id: category.id }));
      expect(history.body).toContainEqual(expect.objectContaining({ id: category.id, nameEn: 'History', deleted: true }));
      const filtered = await as(adult).get(`/transactions?categoryId=${category.id}`).expect(200);
      expect(filtered.body.items[0]).toMatchObject({ id: item.id, categoryId: category.id });
      await as(adult).put(`/transactions/${item.id}`).send({ ...booking, description: 'Still categorised', updatedAt: item.updatedAt }).expect(200);
      await as(adult).post('/transactions/expense').send(booking).expect(404);
      expect((await as(adult).get(`/products/${product.id}`).expect(200)).body.category.nameEn).toBe('History');
      await as(adult).post('/products').send({ name: 'New assignment', categoryId: category.id }).expect(404);
      await expect(prisma.category.delete({ where: { id: category.id } })).rejects.toThrow(/permission denied/i);

      const deletion = await prisma.auditLog.findFirstOrThrow({ where: { entityId: category.id, action: 'category.delete' } });
      expect(deletion.before).toMatchObject({ deleted: false });
      expect(deletion.after).toMatchObject({ deleted: true });
    });

    it('merges categories with preview, moves products/transactions/children, and soft-deletes source', async () => {
      const { body: source } = await as(adult).post('/categories').send({ nameSk: 'Zdrojová', nameEn: 'Source Cat' }).expect(201);
      const { body: target } = await as(adult).post('/categories').send({ nameSk: 'Cieľová', nameEn: 'Target Cat' }).expect(201);
      const { body: childCat } = await as(adult).post('/categories').send({ nameSk: 'Dcérska', nameEn: 'Child Cat', parentId: source.id }).expect(201);
      const account = await newAccount('Merge category account');
      await as(adult).post('/transactions/expense').send({
        accountId: account.id, amount: '4.50', currency: 'EUR', occurredOn: '2026-02-02', categoryId: source.id,
      }).expect(201);
      const { body: product } = await as(adult).post('/products').send({ name: `Merge product ${RUN}`, categoryId: source.id }).expect(201);

      const preview = await as(adult).get(`/categories/${source.id}/merge-preview`).expect(200);
      expect(preview.body).toEqual({ productCount: 1, transactionCount: 1, childCount: 1 });

      await as(adult).post(`/categories/${source.id}/merge`).send({ targetCategoryId: childCat.id }).expect(409);
      await as(adult).post(`/categories/${source.id}/merge`).send({ targetCategoryId: target.id }).expect(200);

      const active = await as(adult).get('/categories?includeDeleted=false').expect(200);
      expect(active.body).not.toContainEqual(expect.objectContaining({ id: source.id }));
      expect(active.body).toContainEqual(expect.objectContaining({ id: childCat.id, parentId: target.id }));
      expect((await as(adult).get(`/products/${product.id}`).expect(200)).body.categoryId).toBe(target.id);
      const txList = await as(adult).get(`/transactions?categoryId=${target.id}`).expect(200);
      expect(txList.body.items).toHaveLength(1);
    });
  });

  describe('accounts', () => {
    it('creates an account whose balance starts at the opening balance', async () => {
      const a = await newAccount('Start');
      expect(a.balance).toBe('100.00');
    });

    it('accepts a decimal comma and a negative opening balance, rejects JSON numbers and bad types', async () => {
      const base = { name: `Comma ${RUN}`, type: 'CASH', currency: 'EUR', openingDate: '2026-01-01' };
      const ok = await as(adult).post('/accounts').send({ ...base, openingBalance: '-12,5' }).expect(201);
      expect(ok.body.openingBalance).toBe('-12.50');
      await as(adult).post('/accounts').send({ ...base, openingBalance: 12.5 }).expect(400);
      await as(adult).post('/accounts').send({ ...base, type: 'INVALID' }).expect(400);
      await as(adult).post('/accounts').send({ ...base, openingDate: '2026-02-30' }).expect(400);
    });

    it('detects a concurrent edit through updatedAt', async () => {
      const a = await newAccount('Concurrent');
      const renamed = await as(adult).put(`/accounts/${a.id}`).send({ name: `Renamed ${RUN}`, updatedAt: a.updatedAt }).expect(200);
      expect(renamed.body.name).toBe(`Renamed ${RUN}`);
      await as(adult).put(`/accounts/${a.id}`).send({ name: 'Stale', updatedAt: a.updatedAt }).expect(409);
    });

    it('hides archived accounts by default and refuses new bookings on them', async () => {
      const a = await newAccount('Archive');
      await as(adult).put(`/accounts/${a.id}`).send({ archived: true, updatedAt: a.updatedAt }).expect(200);
      const list = await as(adult).get('/accounts').expect(200);
      expect(list.body.some((x: { id: string }) => x.id === a.id)).toBe(false);
      const all = await as(adult).get('/accounts?includeArchived=true').expect(200);
      expect(all.body.some((x: { id: string }) => x.id === a.id)).toBe(true);
      await as(adult).post('/transactions/expense').send({ accountId: a.id, amount: '1.00', currency: 'EUR', occurredOn: '2026-02-01' }).expect(404);
    });
  });

  describe('transactions', () => {
    it('derives the balance from income and expenses and ignores bookings before the opening date', async () => {
      const a = await newAccount('Balance');
      await as(adult).post('/transactions/income').send({ accountId: a.id, amount: '50.00', currency: 'EUR', occurredOn: '2026-02-01' }).expect(201);
      await as(adult).post('/transactions/expense').send({ accountId: a.id, amount: '20,50', currency: 'EUR', occurredOn: '2026-02-02' }).expect(201);
      await as(adult).post('/transactions/expense').send({ accountId: a.id, amount: '999.00', currency: 'EUR', occurredOn: '2025-12-31' }).expect(201);
      expect(await balanceOf(a.id)).toBe('129.50');
    });

    it('rejects JSON numbers, zero, bad dates and unknown fields', async () => {
      const a = await newAccount('Validation');
      const ok = { accountId: a.id, amount: '5.00', currency: 'EUR', occurredOn: '2026-02-01' };
      await as(adult).post('/transactions/expense').send({ ...ok, amount: 5 }).expect(400);
      await as(adult).post('/transactions/expense').send({ ...ok, amount: '0' }).expect(400);
      await as(adult).post('/transactions/expense').send({ ...ok, amount: '1.234' }).expect(400);
      await as(adult).post('/transactions/expense').send({ ...ok, occurredOn: '2026-02-30' }).expect(400);
      await as(adult).post('/transactions/expense').send({ ...ok, createdBy: 'someone' }).expect(400);
      await as(adult).post('/transactions/expense').send({ ...ok, toAccountId: a.id }).expect(400);
      expect(await balanceOf(a.id)).toBe('100.00');
    });

    it('returns the same transaction for a repeated Idempotency-Key', async () => {
      const a = await newAccount('Idem');
      const body = { accountId: a.id, amount: '7.00', currency: 'EUR', occurredOn: '2026-02-01' };
      const key = `key-${RUN}-1`;
      const one = await as(adult).post('/transactions/expense').set('Idempotency-Key', key).send(body).expect(201);
      const two = await as(adult).post('/transactions/expense').set('Idempotency-Key', key).send(body).expect(201);
      expect(two.body.id).toBe(one.body.id);
      expect(await prisma.transaction.count({ where: { accountId: a.id } })).toBe(1);
      await as(adult).post('/transactions/expense').set('Idempotency-Key', 'bad key!').send(body).expect(400);
    });

    it('converts a foreign expense using what the bank charged and refuses to guess', async () => {
      const a = await newAccount('Foreign');
      const base = { accountId: a.id, amount: '10.00', currency: 'USD', occurredOn: '2026-02-01' };
      await as(adult).post('/transactions/expense').send(base).expect(400);
      const res = await as(adult).post('/transactions/expense').send({ ...base, accountAmount: '9.20', exchangeRate: '1.0870' }).expect(201);
      expect(res.body).toMatchObject({ amount: '10.00', currency: 'USD', accountAmount: '9.20', amountEur: '9.20', conversionMode: 'BANK' });
      expect(await balanceOf(a.id)).toBe('90.80');
    });

    it('quotes and books ECB rates with half-up rounding and preserves the rate of existing bookings', async () => {
      await prisma.exchangeRate.createMany({ data: [
        { currency: 'USD', rateDate: new Date('2026-02-06'), rate: '2', source: 'ECB' },
        { currency: 'USD', rateDate: new Date('2026-02-09'), rate: '1.25', source: 'ECB' },
      ] });
      const account = await newAccount('ECB reporting');
      const query = '/exchange-rates?currency=USD&date=2026-02-07&amount=8%2C33';
      await as(child).get(query).expect(403);
      const quote = await as(adult).get(query).expect(200);
      expect(quote.body).toMatchObject({ rate: '2', rateDate: '2026-02-06', estimated: true, source: 'ECB', amountEur: '4.17' });
      const booking = { accountId: account.id, currency: 'USD', amount: '8.33', accountAmount: '5', occurredOn: '2026-02-07', conversionMode: 'ECB' };
      const creation = await as(adult).post('/transactions/expense').send(booking).expect(201);
      expect(creation.body).toMatchObject({ exchangeRate: '2', exchangeRateDate: '2026-02-06', estimatedRate: true, amountEur: '4.17', accountAmount: '5.00' });
      expect(await balanceOf(account.id)).toBe('95.00');
      const sameDay = await as(adult).get('/exchange-rates?currency=USD&date=2026-02-09').expect(200);
      expect(sameDay.body).toMatchObject({ rate: '1.25', rateDate: '2026-02-09', estimated: false });

      await prisma.exchangeRate.create({ data: { currency: 'USD', rateDate: new Date('2026-02-07'), rate: '1.9', source: 'ECB' } });
      expect((await as(adult).get(query).expect(200)).body.rate).toBe('1.9');
      expect((await as(adult).get(`${query}&transactionId=${creation.body.id}`).expect(200)).body).toEqual(quote.body);
      const staleQuote = await as(adult).post('/transactions/expense').send({ ...booking, expectedRateDate: '2026-02-06' }).expect(409);
      expect(staleQuote.body.error).toBe('ECB_RATE_CHANGED');
      const updated = await as(adult).put(`/transactions/${creation.body.id}`)
        .send({ ...booking, expectedRateDate: '2026-02-06', description: 'Updated note', updatedAt: creation.body.updatedAt }).expect(200);
      expect(updated.body).toMatchObject({ exchangeRateDate: '2026-02-06', amountEur: '4.17', description: 'Updated note' });

      const usd = await newAccount('ECB transfer', 'USD');
      const transfer = await as(adult).post('/transactions/transfer').send({
        accountId: usd.id, toAccountId: account.id, currency: 'USD', amount: '8.33', toAmount: '6.50',
        occurredOn: '2026-02-06', conversionMode: 'ECB',
      }).expect(201);
      expect(transfer.body).toMatchObject({ amountEur: '4.17', accountAmount: '8.33', toAmount: '6.50', estimatedRate: false });
      expect(await balanceOf(usd.id)).toBe('91.67');
      expect(await balanceOf(account.id)).toBe('101.50');
    });

    it('rejects missing ECB rates and permits manual and bank conversion in their absence', async () => {
      const account = await newAccount('ECB fallback', 'PLN');
      const body = { accountId: account.id, currency: 'PLN', amount: '12', occurredOn: '1990-01-01' };
      const quote = await as(adult).get('/exchange-rates?currency=PLN&date=1990-01-01&amount=12').expect(400);
      expect(quote.body.error).toBe('ECB_RATE_UNAVAILABLE');
      const unavailable = await as(adult).post('/transactions/income').send({ ...body, conversionMode: 'ECB' }).expect(400);
      expect(unavailable.body.error).toBe('ECB_RATE_UNAVAILABLE');
      await as(adult).post('/transactions/income').send({ ...body, conversionMode: 'ECB', amountEur: '3' }).expect(400);
      const manual = await as(adult).post('/transactions/income').send({ ...body, conversionMode: 'MANUAL', amountEur: '3' }).expect(201);
      const bank = await as(adult).post('/transactions/income').send({ ...body, conversionMode: 'BANK', exchangeRate: '4' }).expect(201);
      for (const response of [manual, bank]) {
        expect(response.body).toMatchObject({ amountEur: '3.00', exchangeRateDate: null, estimatedRate: false });
      }
    });

    it('imports all four ECB series atomically, resumes from saved dates and tolerates retries', async () => {
      const service = app.get(ExchangeRatesService);
      const date = '2026-02-10';
      const currencies = ['USD', 'CZK', 'PLN', 'HUF'] as const;
      const header = 'CURRENCY,CURRENCY_DENOM,TIME_PERIOD,OBS_VALUE\n';
      const csv = header + currencies.map((currency) => `${currency},EUR,${date},2.12345678`).join('\n');
      const fetchStub = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchStub);
      try {
        fetchStub.mockResolvedValueOnce(new Response(csv)).mockResolvedValueOnce(new Response(csv));
        await service.refresh();
        await service.refresh();
        const secondUrl = fetchStub.mock.calls[1]![0] as URL;
        expect(secondUrl.searchParams.get('startPeriod')).toBe(date);
        const rows = await prisma.exchangeRate.findMany({ where: { rateDate: new Date(date) } });
        expect(rows).toHaveLength(4);
        expect(rows.every((row) => row.source === 'ECB' && row.rate.toString() === '2.12345678')).toBe(true);

        fetchStub.mockResolvedValueOnce(new Response(header + 'USD,EUR,2026-02-11,2\nCZK,EUR,2026-02-11,invalid'));
        await expect(service.refresh()).rejects.toThrow();
        fetchStub.mockResolvedValueOnce(new Response('', { status: 503 }));
        await expect(service.refresh()).rejects.toThrow(/HTTP 503/);
        expect(await prisma.exchangeRate.count({ where: { rateDate: new Date('2026-02-11') } })).toBe(0);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('keeps transfers out of income and expense and moves money between accounts', async () => {
      const from = await newAccount('From', 'EUR', '200.00');
      const to = await newAccount('To', 'EUR', '10.00');
      const res = await as(adult)
        .post('/transactions/transfer')
        .send({ accountId: from.id, toAccountId: to.id, amount: '75.00', currency: 'EUR', occurredOn: '2026-02-01' })
        .expect(201);
      expect(res.body).toMatchObject({ type: 'TRANSFER', amount: '75.00', toAmount: '75.00' });
      expect(await balanceOf(from.id)).toBe('125.00');
      expect(await balanceOf(to.id)).toBe('85.00');

      for (const type of ['INCOME', 'EXPENSE']) {
        const list = await as(adult).get(`/transactions?type=${type}&accountId=${from.id}`).expect(200);
        expect(list.body.items).toHaveLength(0);
      }
      const both = await as(adult).get(`/transactions?type=TRANSFER&accountId=${to.id}`).expect(200);
      expect(both.body.total).toBe(1);
    });

    it('stores both amounts of a cross-currency transfer and requires the target amount', async () => {
      const eur = await newAccount('EurSide', 'EUR', '500.00');
      const usd = await newAccount('UsdSide', 'USD', '0.00');
      const base = { accountId: eur.id, toAccountId: usd.id, amount: '100.00', currency: 'EUR', occurredOn: '2026-02-01' };
      await as(adult).post('/transactions/transfer').send(base).expect(400);
      const res = await as(adult).post('/transactions/transfer').send({ ...base, toAmount: '108.00' }).expect(201);
      expect(res.body).toMatchObject({ amount: '100.00', amountEur: '100.00', toAmount: '108.00' });
      expect(await balanceOf(eur.id)).toBe('400.00');
      expect(await balanceOf(usd.id)).toBe('108.00');
    });

    it('rejects a transfer to the same account, a transfer with a category and a missing target', async () => {
      const a = await newAccount('Same');
      const b = await newAccount('Other');
      const base = { amount: '5.00', currency: 'EUR', occurredOn: '2026-02-01' };
      await as(adult).post('/transactions/transfer').send({ ...base, accountId: a.id, toAccountId: a.id }).expect(400);
      await as(adult).post('/transactions/transfer').send({ ...base, accountId: a.id }).expect(400);
      const cats = await as(adult).get('/categories').expect(200);
      await as(adult)
        .post('/transactions/transfer')
        .send({ ...base, accountId: a.id, toAccountId: b.id, categoryId: cats.body[0].id })
        .expect(400);
    });

    it('soft-deletes: the balance recovers, the row stays and an audit row is written in the same step', async () => {
      const a = await newAccount('Delete');
      const created = await as(adult)
        .post('/transactions/expense')
        .send({ accountId: a.id, amount: '30.00', currency: 'EUR', occurredOn: '2026-02-01', description: 'Test' })
        .expect(201);
      expect(await balanceOf(a.id)).toBe('70.00');

      await as(adult).del(`/transactions/${created.body.id}`).expect(204);
      expect(await balanceOf(a.id)).toBe('100.00');
      await as(adult).del(`/transactions/${created.body.id}`).expect(404);

      const visible = await as(adult).get(`/transactions?accountId=${a.id}`).expect(200);
      expect(visible.body.total).toBe(0);
      const withDeleted = await as(adult).get(`/transactions?accountId=${a.id}&includeDeleted=true`).expect(200);
      expect(withDeleted.body.items[0]).toMatchObject({ id: created.body.id, deleted: true });

      const audit = await prisma.auditLog.findMany({ where: { entityType: 'transaction', entityId: created.body.id } });
      expect(audit.map((r) => r.action).sort()).toEqual(['transaction.create', 'transaction.delete']);
    });

    it('updates with the current updatedAt, refuses a stale one and audits before and after', async () => {
      const a = await newAccount('Update');
      const created = await as(adult)
        .post('/transactions/expense')
        .send({ accountId: a.id, amount: '10.00', currency: 'EUR', occurredOn: '2026-02-01' })
        .expect(201);
      const edit = { accountId: a.id, amount: '12.00', currency: 'EUR', occurredOn: '2026-02-01', updatedAt: created.body.updatedAt };
      const updated = await as(adult).put(`/transactions/${created.body.id}`).send(edit).expect(200);
      expect(updated.body.amount).toBe('12.00');
      expect(await balanceOf(a.id)).toBe('88.00');

      await as(adult).put(`/transactions/${created.body.id}`).send({ ...edit, amount: '13.00' }).expect(409);

      const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: created.body.id, action: 'transaction.update' } });
      expect(row.before).toMatchObject({ amount: '10.00' });
      expect(row.after).toMatchObject({ amount: '12.00' });
    });

    it('lists with pagination and rejects invalid filters', async () => {
      const a = await newAccount('Paging');
      for (const day of ['01', '02', '03']) {
        await as(adult).post('/transactions/income').send({ accountId: a.id, amount: '1.00', currency: 'EUR', occurredOn: `2026-02-${day}` }).expect(201);
      }
      const page = await as(adult).get(`/transactions?accountId=${a.id}&pageSize=2&page=2`).expect(200);
      expect(page.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
      expect(page.body.items.map((item: { occurredOn: string }) => item.occurredOn)).toEqual(['2026-02-01']);
      const oldestFirst = await as(adult).get(`/transactions?accountId=${a.id}&order=asc&pageSize=2`).expect(200);
      expect(oldestFirst.body.items.map((item: { occurredOn: string }) => item.occurredOn)).toEqual(['2026-02-01', '2026-02-02']);
      const oldestSecondPage = await as(adult).get(`/transactions?accountId=${a.id}&order=asc&pageSize=2&page=2`).expect(200);
      expect(oldestSecondPage.body.items.map((item: { occurredOn: string }) => item.occurredOn)).toEqual(['2026-02-03']);
      const csv = await as(adult).get(`/transactions/export?accountId=${a.id}&order=asc`).expect(200);
      expect(csv.text.trim().split('\r\n').slice(1).map((row) => row.split(',')[1])).toEqual(['"2026-02-01"', '"2026-02-02"', '"2026-02-03"']);
      await as(adult).get('/transactions?pageSize=1000').expect(400);
      await as(adult).get('/transactions?order=amount').expect(400);
      await as(adult).get('/transactions?from=2026-13-01').expect(400);
      const range = await as(adult).get(`/transactions?accountId=${a.id}&from=2026-02-02&to=2026-02-03`).expect(200);
      expect(range.body.total).toBe(2);
    });
  });

  describe('database guarantees', () => {
    it('rejects inconsistent rows through CHECK constraints even if the API were bypassed', async () => {
      const a = await newAccount('Check');
      const user = await prisma.user.findUniqueOrThrow({ where: { email: email('adult') } });
      const base = {
        accountId: a.id,
        currency: 'EUR' as const,
        occurredOn: new Date('2026-02-01T00:00:00.000Z'),
        createdBy: user.id,
        amount: '5.00',
        amountEur: '5.00',
        accountAmount: '5.00',
      };
      await expect(prisma.transaction.create({ data: { ...base, type: 'EXPENSE', amount: '0.00' } })).rejects.toThrow();
      await expect(prisma.transaction.create({ data: { ...base, type: 'TRANSFER' } })).rejects.toThrow();
      await expect(prisma.transaction.create({ data: { ...base, type: 'TRANSFER', toAccountId: a.id, toAmount: '5.00' } })).rejects.toThrow();
      await expect(prisma.transaction.create({ data: { ...base, type: 'EXPENSE', toAmount: '5.00' } })).rejects.toThrow();
    });

    it('does not let the app role delete accounts or transactions', async () => {
      await expect(prisma.transaction.deleteMany({})).rejects.toThrow();
      await expect(prisma.account.deleteMany({})).rejects.toThrow();
    });
  });
});
