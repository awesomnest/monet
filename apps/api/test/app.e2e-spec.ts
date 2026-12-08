import { randomUUID } from 'node:crypto';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { clearAiModelCooldowns } from '../src/ai/ai-provider.js';
import { AiSuggestionsService } from '../src/ai/ai-suggestions.service.js';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config/app-config.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { RedisService } from '../src/redis/redis.module.js';
import { QueueService } from '../src/queues/queue.service.js';
import { hashPassword } from '../src/auth/crypto.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

/**
 * Integration tests: the real app against the dev PostgreSQL and Redis (podman compose up),
 * but inside a throwaway schema and Redis database 1 (see test/global-setup.ts). The dev data
 * is never touched. Required environment: the normal .env values.
 */
const RUN = `it${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;

describe('MONET API (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let server: ReturnType<INestApplication['getHttpServer']>;

  // Each request gets its own client IP (X-Forwarded-For, the app trusts it in tests), so the
  // per-IP lockout of one test never affects another. Tests of the IP rule pass a fixed IP.
  let ipCounter = 0;
  const nextIp = () => `10.${(RUN.length + ++ipCounter) % 250}.${Date.now() % 250}.${ipCounter % 250}`;
  const login = (e: string, password = PASSWORD, ip = nextIp()) =>
    request(server).post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email: e, password });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    (app as unknown as { set(k: string, v: unknown): void }).set('trust proxy', true);
    await app.init();
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    const stale = await redis.client.keys('login:fail:*');
    if (stale.length) await redis.client.del(...stale);

    const passwordHash = await hashPassword(PASSWORD);
    await prisma.user.createMany({
      data: [
        { email: email('admin'), passwordHash, role: 'ADMIN' },
        { email: email('adult'), passwordHash, role: 'ADULT' },
        { email: email('child'), passwordHash, role: 'CHILD' },
        { email: email('inactive'), passwordHash, role: 'ADULT', isActive: false },
        { email: email('lock'), passwordHash, role: 'ADULT' },
      ],
    });
  });

  afterAll(async () => {
    const keys = await redis.client.keys('login:fail:*');
    if (keys.length) await redis.client.del(...keys);
    await app.close();
  });

  describe('health', () => {
    it('GET /health is public', async () => {
      await request(server).get('/api/v1/health').expect(200, { status: 'ok' });
    });

    it('GET /ready reports PostgreSQL, Redis and the queues', async () => {
      await vi.waitFor(async () => {
        await request(server).get('/api/v1/ready').expect(200, {
          status: 'ok', checks: { database: true, redis: true, queues: true },
        });
      }, { timeout: 5_000 });
    });

    it('GET /ready returns 503 when the workers cannot accept jobs', async () => {
      const queues = vi.spyOn(app.get(QueueService), 'isReady').mockResolvedValueOnce(false);
      try {
        await request(server).get('/api/v1/ready').expect(503, {
          error: 'SERVICE_UNAVAILABLE', message: 'Dependencies unavailable', status: 'unavailable',
          checks: { database: true, redis: true, queues: false },
        });
      } finally {
        queues.mockRestore();
      }
    });
  });

  describe('authentication', () => {
    it('rejects requests without a token', async () => {
      const res = await request(server).get('/api/v1/auth/me').expect(401);
      expect(res.body).toEqual({ error: 'UNAUTHENTICATED', message: 'Authentication required' });
    });

    it('logs in, sets an httpOnly SameSite=Strict refresh cookie and never returns the refresh token in the body', async () => {
      const res = await login(email('adult')).expect(200);
      expect(res.body.accessToken).toBeTruthy();
      expect(res.body.refreshToken).toBeUndefined();
      expect(res.body.user.role).toBe('ADULT');
      const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('monet_refresh='))!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    });

    it('gives the same generic 401 for wrong password, unknown email and inactive user', async () => {
      const bodies = await Promise.all([
        login(email('adult'), 'wrong-password-xx').expect(401),
        login(email('does-not-exist')).expect(401),
        login(email('inactive')).expect(401),
      ]);
      for (const b of bodies) expect(b.body).toEqual({ error: 'UNAUTHENTICATED', message: 'Authentication required' });
    });

    it('validates input and does not leak validation details', async () => {
      const res = await request(server).post('/api/v1/auth/login').send({ email: 'nope', password: '' }).expect(400);
      expect(res.body).toEqual({ error: 'VALIDATION_FAILED', message: 'Invalid request' });
    });

    it('rejects unknown fields (allow-list validation)', async () => {
      await request(server)
        .post('/api/v1/auth/login')
        .send({ email: email('adult'), password: PASSWORD, role: 'ADMIN' })
        .expect(400);
    });

    it('locks the account after 5 failures and then refuses even the right password', async () => {
      for (let i = 0; i < 5; i++) await login(email('lock'), 'wrong-password-xx').expect(401);
      const res = await login(email('lock')).expect(429);
      expect(res.body.error).toBe('RATE_LIMITED');
      expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    });

    it('locks an IP address after 5 failures, whatever account is tried', async () => {
      const ip = '10.99.99.99';
      for (let i = 0; i < 5; i++) await login(email(`nobody${i}`), 'wrong-password-xx', ip).expect(401);
      await login(email('adult'), PASSWORD, ip).expect(429);
      // A different IP is not affected.
      await login(email('adult')).expect(200);
    });
  });

  describe('refresh token rotation', () => {
    const cookieOf = (res: request.Response) =>
      (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('monet_refresh='))!.split(';')[0]!;

    it('rotates on every use and revokes the whole family when an old token is replayed', async () => {
      const first = await login(email('adult')).expect(200);
      const c1 = cookieOf(first);

      const second = await request(server).post('/api/v1/auth/refresh').set('Cookie', c1).expect(200);
      const c2 = cookieOf(second);
      expect(c2).not.toBe(c1);
      expect(second.body.accessToken).toBeTruthy();

      // Replaying the first (already used) token is detected as theft.
      await request(server).post('/api/v1/auth/refresh').set('Cookie', c1).expect(401);
      // ...and the legitimate newest token of that family no longer works either.
      await request(server).post('/api/v1/auth/refresh').set('Cookie', c2).expect(401);
    });

    it('refuses a refresh from a foreign Origin', async () => {
      const first = await login(email('adult')).expect(200);
      await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookieOf(first))
        .set('Origin', 'https://evil.example')
        .expect(403);
    });

    it('refuses a refresh without a cookie', async () => {
      await request(server).post('/api/v1/auth/refresh').expect(401);
    });

    it('logout revokes the refresh tokens', async () => {
      const first = await login(email('child')).expect(200);
      await request(server)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${first.body.accessToken}`)
        .expect(204);
      await request(server).post('/api/v1/auth/refresh').set('Cookie', cookieOf(first)).expect(401);
    });
  });

  describe('role guard and audit log', () => {
    it.each(['adult', 'child'])('forbids %s from reading the audit log or accessing settings', async (role) => {
      const { body } = await login(email(role)).expect(200);
      const authorization = `Bearer ${body.accessToken}`;
      await request(server).get('/api/v1/audit-logs').set('Authorization', authorization).expect(403);
      await request(server).get('/api/v1/settings').set('Authorization', authorization).expect(403);
      await request(server)
        .put('/api/v1/settings')
        .set('Authorization', authorization)
        .send({ aiProvider: 'LOCAL', updatedAt: null })
        .expect(403);
    });

    it('lets ADMIN read the audit log, which contains the login events and no secrets', async () => {
      const { body } = await login(email('admin')).expect(200);
      const res = await request(server)
        .get('/api/v1/audit-logs?entityType=auth&pageSize=100')
        .set('Authorization', `Bearer ${body.accessToken}`)
        .expect(200);
      const actions = res.body.items.map((i: { action: string }) => i.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed']));
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toMatch(/argon2|passwordHash|refreshToken|accessToken/i);
    });

    it('filters and paginates audit events by actor, entity and inclusive UTC dates', async () => {
      const { body } = await login(email('admin')).expect(200);
      const { id: actorId } = body.user as { id: string };
      const entityType = 'filter_test';
      const row = { entityType, entityId: 'legacy-entry', actorId };
      await prisma.auditLog.createMany({ data: [
        { ...row, action: 'too_early', createdAt: new Date('2026-05-02T23:59:59.999Z') },
        { ...row, action: 'start', createdAt: new Date('2026-05-03T00:00:00.000Z') },
        { ...row, action: 'wrong_actor', actorId: null, createdAt: new Date('2026-05-03T00:00:00.000Z') },
        { ...row, action: 'wrong_entity', entityType: 'other', createdAt: new Date('2026-05-03T00:00:00.000Z') },
        {
          ...row,
          action: 'end',
          createdAt: new Date('2026-05-03T23:59:59.999Z'),
          before: { amount: '12.50', passwordHash: 'stored-secret' },
          after: { amount: '13.50', data: [{ apiKey: 'stored-secret', isActive: true }] },
        },
        { ...row, action: 'too_late', createdAt: new Date('2026-05-04T00:00:00.000Z') },
      ] });

      const getAudit = () => request(server).get('/api/v1/audit-logs').set('Authorization', `Bearer ${body.accessToken}`);
      const filter = { entityType, actorId, from: '2026-05-03', to: '2026-05-03', pageSize: 1 };
      const first = await getAudit().query(filter).expect(200);
      expect(first.body).toMatchObject({ page: 1, pageSize: 1, total: 2, items: [{
        id: expect.any(String),
        action: 'end',
        before: { amount: '12.50' },
        after: { amount: '13.50', data: [{ isActive: true }] },
      }] });
      expect(JSON.stringify(first.body)).not.toContain('stored-secret');
      const second = await getAudit().query({ ...filter, page: 2, entityId: row.entityId }).expect(200);
      expect(second.body).toMatchObject({ page: 2, total: 2, items: [{ action: 'start' }] });

      for (const invalid of [{ actorId: 'invalid' }, { to: '2026-02-30' }, { from: '2026-05-04', to: '2026-05-03' }]) {
        await getAudit().query(invalid).expect(400);
      }
    });

    it('rejects a tampered access token', async () => {
      const { body } = await login(email('admin')).expect(200);
      const tampered = `${body.accessToken.slice(0, -3)}abc`;
      await request(server).get('/api/v1/audit-logs').set('Authorization', `Bearer ${tampered}`).expect(401);
    });

    it('rejects a token signed with the "none" algorithm', async () => {
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'x', role: 'ADMIN' })}.`;
      await request(server).get('/api/v1/audit-logs').set('Authorization', `Bearer ${forged}`).expect(401);
    });

    it('the database refuses UPDATE and DELETE on audit_logs for the app role', async () => {
      await expect(prisma.auditLog.updateMany({ data: { action: 'tampered' } })).rejects.toThrow();
      await expect(prisma.auditLog.deleteMany({})).rejects.toThrow();
    });
  });

  describe('system settings', () => {
    it('serves only known, validated settings and rejects invalid changes', async () => {
      await request(server).get('/api/v1/settings').expect(401);
      const { body } = await login(email('admin')).expect(200);
      const authorization = `Bearer ${body.accessToken}`;
      await prisma.setting.create({ data: { key: 'aiApiKey', value: 'stored-secret' } });

      const result = await request(server).get('/api/v1/settings').set('Authorization', authorization).expect(200);
      expect(result.body).toEqual({
        aiProvider: 'OFF', updatedAt: null, baseCurrency: 'EUR', version: expect.any(String), daliFoodServiceEnabled: expect.any(Boolean),
      });
      const malformed = await prisma.setting.create({ data: { key: 'aiProvider', value: { apiKey: 'stored-secret' } } });
      try {
        const legacy = await request(server).get('/api/v1/settings').set('Authorization', authorization).expect(200);
        expect(legacy.body).toEqual({ ...result.body, updatedAt: malformed.updatedAt.toISOString() });
        for (const invalid of [
          { aiProvider: 'OFF', updatedAt: null, aiApiKey: 'rejected-secret' },
          { aiProvider: 'OFF', updatedAt: null, daliFoodServiceEnabled: true },
          { aiProvider: 'OFF', updatedAt: null, baseCurrency: 'USD' },
          { aiProvider: 'invalid', updatedAt: null },
          { aiProvider: 'LOCAL' },
          { aiProvider: 'LOCAL', updatedAt: 'invalid' },
        ]) {
          await request(server).put('/api/v1/settings').set('Authorization', authorization).send(invalid).expect(400);
        }
      } finally {
        await prisma.setting.deleteMany({ where: { key: { in: ['aiProvider', 'aiApiKey'] } } });
      }
      expect(await prisma.auditLog.count({ where: { entityType: 'setting', entityId: 'aiProvider' } })).toBe(0);
    });

    it('applies each settings revision once and records the committed before and after values', async () => {
      const { body } = await login(email('admin')).expect(200);
      const authorization = `Bearer ${body.accessToken}`;
      const put = (aiProvider: string, updatedAt: string | null) => request(server)
        .put('/api/v1/settings').set('Authorization', authorization).send({ aiProvider, updatedAt });
      const initial = await put('OFF', null).expect(200);
      expect(initial.body.updatedAt).toBeNull();

      const attempts = await Promise.all([put('LOCAL', null), put('OPENAI', null)]);
      expect(attempts.map((attempt) => attempt.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const first = attempts.find((attempt) => attempt.status === 200)!;
      const revision = first.body.updatedAt as string;
      await put('AZURE_OPENAI', null).expect(409);
      await put(first.body.aiProvider as string, revision).expect(200, first.body);
      const second = await put('AZURE_OPENAI', revision).expect(200);
      expect(second.body.updatedAt).not.toBe(revision);
      await request(server).get('/api/v1/settings').set('Authorization', authorization).expect(200, second.body);

      const audit = await request(server)
        .get('/api/v1/audit-logs?entityType=setting&entityId=aiProvider')
        .set('Authorization', authorization)
        .expect(200);
      expect(audit.body).toMatchObject({ total: 2, items: [
        { actorId: body.user.id, action: 'setting.update', before: { aiProvider: first.body.aiProvider }, after: { aiProvider: 'AZURE_OPENAI' } },
        { actorId: body.user.id, action: 'setting.update', before: { aiProvider: 'OFF' }, after: { aiProvider: first.body.aiProvider } },
      ] });
    });

    it('replaces and removes saved AI credentials without exposing them in settings or audit history', async () => {
      const http = request(server);
      const admin = { Authorization: `Bearer ${(await login(email('admin')).expect(200)).body.accessToken}` };
      const setting = () => http.get('/api/v1/settings').set(admin).expect(200);
      const save = (updatedAt: string | null, changes: { aiApiKey?: string | null; aiModel?: string } = {}) => http
        .put('/api/v1/settings').set(admin).send({ aiProvider: 'OPENAI', updatedAt, ...changes });
      const config = app.get(AppConfig);
      const readConfig = config.get.bind(config);
      const environment = vi.spyOn(config, 'get').mockImplementation((name) => {
        if (name === 'OPENAI_API_KEY') return 'fixture-env-key';
        if (name === 'LOCAL_AI_API_KEY') return '';
        return readConfig(name);
      });
      const dispatch = vi.spyOn(app.get(QueueService), 'dispatchAiSuggestions').mockResolvedValue(undefined);

      try {
        const key = 'fixture-saved-key';
        const replacement = 'fixture-replacement-key';
        const initial = (await setting()).body;
        await save(initial.updatedAt, { aiApiKey: 'invalid\nkey' }).expect(400);
        const first = await save(initial.updatedAt, { aiModel: 'fixture-model', aiApiKey: key }).expect(200);
        expect(first.body).toMatchObject({ aiApiKeySource: 'saved', aiReady: true });
        const { value } = await prisma.setting.findUniqueOrThrow({ where: { key: 'aiProvider' } });
        const encrypted = (value as { encryptedAiApiKey: string }).encryptedAiApiKey;
        expect(encrypted).toEqual(expect.any(String));
        expect(JSON.stringify(value)).not.toContain(key);
        expect(first.text).not.toContain(key);
        expect(first.text).not.toContain(encrypted);
        await save(first.body.updatedAt).expect(200, first.body);
        await save(first.body.updatedAt, { aiApiKey: key }).expect(200, first.body);

        const rotated = await save(first.body.updatedAt, { aiApiKey: replacement }).expect(200);
        expect(rotated.body.updatedAt).not.toBe(first.body.updatedAt);
        await save(first.body.updatedAt, { aiApiKey: null }).expect(409);
        const reloaded = await setting();
        expect(reloaded.body).toEqual(rotated.body);
        expect(reloaded.text).not.toContain(replacement);

        const removed = await save(rotated.body.updatedAt, { aiApiKey: null }).expect(200);
        expect(removed.body).toMatchObject({ aiApiKeySource: 'environment', aiReady: true });
        const row = await prisma.setting.findUniqueOrThrow({ where: { key: 'aiProvider' } });
        expect(row.value).toEqual({ aiProvider: 'OPENAI', aiModel: 'fixture-model' });

        const local = (updatedAt: string, aiEndpoint: string, aiApiKey?: string) => http.put('/api/v1/settings').set(admin)
          .send({ aiProvider: 'LOCAL', aiModel: 'fixture-model', aiEndpoint, aiApiKey, updatedAt }).expect(200);
        const localSaved = await local(removed.body.updatedAt, 'https://first.test/v1', replacement);
        expect(localSaved.body).toMatchObject({ aiApiKeySource: 'saved', aiReady: true });
        const equivalentUrl = await local(localSaved.body.updatedAt, 'https://first.test/v1/');
        expect(equivalentUrl.body).toEqual(localSaved.body);
        const changedUrl = await local(localSaved.body.updatedAt, 'https://second.test/v1');
        expect(changedUrl.body).toMatchObject({ aiEndpoint: 'https://second.test/v1', aiReady: true });
        expect(changedUrl.body).not.toHaveProperty('aiApiKeySource');

        const audit = await http.get('/api/v1/audit-logs?entityType=setting&entityId=aiProvider').set(admin).expect(200);
        for (const secret of [key, replacement, encrypted, 'fixture-env-key', 'encryptedAiApiKey']) {
          expect(audit.text).not.toContain(secret);
        }
      } finally {
        dispatch.mockRestore();
        environment.mockRestore();
      }
    });

    it('classifies unknown products with a UI-saved key and applies a mapping after Inbox approval', async () => {
      const http = request(server);
      const admin = { Authorization: `Bearer ${(await login(email('admin')).expect(200)).body.accessToken}` };
      const adult = { Authorization: `Bearer ${(await login(email('adult')).expect(200)).body.accessToken}` };
      const settingsPath = '/api/v1/settings';
      const inboxPath = '/api/v1/inbox';
      const setting = (await http.get(settingsPath).set(admin).expect(200)).body;
      const off = (await http.put(settingsPath).set(admin).send({
        aiProvider: 'OFF', updatedAt: setting.updatedAt,
      }).expect(200)).body;
      await http.put(settingsPath).set(adult).send({
        aiProvider: 'OPENAI', aiModel: 'fixture-model', updatedAt: off.updatedAt,
      }).expect(403);
      await http.put(settingsPath).set(admin).send({
        aiProvider: 'LOCAL', aiModel: 'fixture-model', aiEndpoint: 'http://local.test/v1', updatedAt: off.updatedAt,
      }).expect(400);

      const merchant = 'AI integration market';
      const names = ['AI juice', 'AI relish', 'AI jam', 'AI invalid response', 'AI refused request'];
      const key = 'provider-test-key';
      const config = app.get(AppConfig);
      const readConfig = config.get.bind(config);
      const environment = vi.spyOn(config, 'get').mockImplementation((name) => name === 'OPENAI_API_KEY' ? '' : readConfig(name));
      const classified: string[] = [];
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        expect(url).toBe('https://api.openai.com/v1/chat/completions');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
        const body = JSON.parse(init?.body as string) as { model: string; messages: { role: string; content: string }[] };
        const payload = JSON.parse(body.messages.find((message) => message.role === 'user')!.content) as
          | { rawName: string; merchantName: string | null }
          | { groups: { merchantName: string | null; items: { index: number; rawName: string }[] }[] };
        const toProposal = (rawName: string) => {
          if (!names.includes(rawName)) return null;
          return {
            productName: `Suggested ${rawName}`,
            categoryName: 'AI test drinks',
            defaultUnit: 'L',
            variant: { name: '1 L', sizeAmount: '1.000', sizeUnit: 'L' },
            confidence: rawName === names[0] ? 0.98 : 0.7,
            ...(rawName === names[3] ? { productId: '00000000-0000-7000-8000-000000000001' } : {}),
          };
        };
        if ('groups' in payload) {
          const items = payload.groups.flatMap((group) =>
            group.items.map((item) => ({ ...item, merchantName: group.merchantName })),
          );
          for (const item of items) {
            if (!names.includes(item.rawName)) continue;
            expect(item.merchantName).toBe(merchant);
            expect(body.model).toBe('fixture-model');
            classified.push(item.rawName);
          }
          if (items.some((item) => item.rawName === names[4])) {
            return Response.json({ detail: key }, { status: 401 });
          }
          return Response.json({
            choices: [{
              message: {
                content: JSON.stringify(items.map((item) => ({
                  index: item.index,
                  classification: names.includes(item.rawName) ? toProposal(item.rawName) : null,
                }))),
              },
            }],
          });
        }
        if (!names.includes(payload.rawName)) return Response.json({ choices: [{ message: { content: 'null' } }] });
        expect(payload).toEqual({ rawName: payload.rawName, merchantName: merchant });
        expect(body.model).toBe('fixture-model');
        classified.push(payload.rawName);
        if (payload.rawName === names[4]) return Response.json({ detail: key }, { status: 401 });
        return Response.json({ choices: [{ message: { content: JSON.stringify(toProposal(payload.rawName)) } }] });
      });
      const ekasa = app.get(EkasaClient);
      const lookup = ekasa.fetchFn;
      const qrPayload = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const refusedQrPayload = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
      ekasa.fetchFn = (_url, init) => {
        const uid = (JSON.parse(init?.body as string) as { receiptId: string }).receiptId;
        const batchNames = uid === refusedQrPayload ? [names[4]!] : names.slice(0, 4);
        return Promise.resolve(Response.json({ returnValue: 0, receipt: {
          receiptId: uid, ico: '12398281', issueDate: '20.04.2026 14:00:00', totalPrice: batchNames.length * 2, type: 'PD',
          organization: { ico: '12398281', name: merchant },
          items: batchNames.map((name) => ({ name, itemType: 'K', quantity: 1, price: 2 })),
        } }));
      };

      try {
        const category = await prisma.category.create({ data: { nameSk: 'Testovacie nápoje AI', nameEn: 'AI test drinks' } });
        const account = await prisma.account.create({ data: {
          name: 'AI integration account', type: 'BANK', currency: 'EUR', openingDate: new Date('2026-01-01'),
        } });
        const { body } = await http.post('/api/v1/receipts').set(adult).send({ qrPayload, accountId: account.id }).expect(201);
        const receiptId = body.id as string;
        const lines = await prisma.receiptItem.findMany({ where: { receiptId }, orderBy: { position: 'asc' } });
        expect(lines.map((line) => line.rawName)).toEqual(names.slice(0, 4));
        const where = { entityId: { in: lines.map(({ id }) => id) } };
        const queues = app.get(QueueService);
        await queues.dispatchAiSuggestions();
        expect(classified).toEqual([]);
        expect(await prisma.inboxItem.count({ where: { ...where, type: 'UNKNOWN_PRODUCT', status: 'OPEN' } })).toBe(4);
        const manualTask = await prisma.inboxItem.findUniqueOrThrow({
          where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId: lines[0]!.id } },
        });
        const before = await prisma.transaction.findUniqueOrThrow({ where: { receiptId } });

        const enabled = await http.put(settingsPath).set(admin).send({
          aiProvider: 'OPENAI', aiModel: 'fixture-model', aiApiKey: key, updatedAt: off.updatedAt,
        }).expect(200);
        expect(enabled.body).toMatchObject({ aiModel: 'fixture-model', aiReady: true });
        expect(enabled.text).not.toContain(key);
        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({ where: { ...where, type: 'AI_SUGGESTION', status: 'OPEN' } })).toBe(3);
        }, { timeout: 8_000 });
        await http.post('/api/v1/receipts').set(adult).send({ qrPayload: refusedQrPayload, accountId: account.id }).expect(201);
        await queues.dispatchAiSuggestions();
        await vi.waitFor(async () => {
          const failures = await http.get(`${settingsPath}/failed-jobs`).set(admin).expect(200);
          expect(failures.body).toEqual(expect.arrayContaining([expect.objectContaining({ queue: 'ai', reason: 'AI_PROVIDER_REJECTED' })]));
          expect(failures.text).not.toContain(key);
        }, { timeout: 8_000 });
        expect(classified.sort()).toEqual([...names].sort());
        await http.post(`${inboxPath}/${manualTask.id}/resolve`).set(adult).send({}).expect(409);
        expect(await prisma.itemMapping.count({ where: { merchantId: body.merchantId as string } })).toBe(0);
        expect(await prisma.transaction.findUniqueOrThrow({ where: { receiptId } })).toEqual(before);

        const proposal = async (index: number) => prisma.inboxItem.findUniqueOrThrow({
          where: { type_entityId: { type: 'AI_SUGGESTION', entityId: lines[index]!.id } },
        });
        const accepted = await proposal(0);
        expect(accepted.payload).toMatchObject({ categoryId: category.id, defaultUnit: 'L', variant: { sizeAmount: '1.000' } });
        await http.post(`${inboxPath}/bulk-resolve`).set(adult).send({ minimumConfidence: 0.95 })
          .expect(201).expect(({ body }) => expect(body).toEqual(expect.arrayContaining([expect.objectContaining({ id: accepted.id, success: true })])));
        const edited = await proposal(1);
        await http.post(`${inboxPath}/${edited.id}/resolve`).set(adult).send({ newProduct: { name: 'Edited relish' } }).expect(200);
        const rejected = await proposal(2);
        await http.post(`${inboxPath}/${rejected.id}/dismiss`).set(adult).expect(200);
        await queues.dispatchAiSuggestions();

        const remaining = await prisma.inboxItem.findMany({ where: { ...where, type: 'UNKNOWN_PRODUCT', status: 'OPEN' } });
        expect(remaining.map(({ entityId }) => entityId).sort()).toEqual(lines.slice(2).map(({ id }) => id).sort());
        expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: rejected.id } })).toMatchObject({ status: 'DISMISSED' });
        const mappings = await prisma.itemMapping.findMany({
          where: { merchantId: body.merchantId as string }, orderBy: { normalizedName: 'asc' }, include: { product: true, productVariant: true },
        });
        expect(mappings).toMatchObject([
          { source: 'AI', product: { categoryId: category.id, defaultUnit: 'L' }, productVariant: { name: '1 L' } },
          { source: 'MANUAL', product: { name: 'Edited relish' } },
        ]);
        expect(await prisma.transaction.findUniqueOrThrow({ where: { receiptId } })).toEqual(before);
      } finally {
        try {
          const current = (await http.get(settingsPath).set(admin).expect(200)).body;
          await http.put(settingsPath).set(admin).send({ aiProvider: 'OFF', updatedAt: current.updatedAt }).expect(200);
        } finally {
          ekasa.fetchFn = lookup;
          provider.mockRestore();
          environment.mockRestore();
        }
      }
    }, 15_000);

    it('supports comma-separated Gemini fallback models, configurable batch size/retry interval, periodic retries, and manual Inbox check', async () => {
      const http = request(server);
      const admin = { Authorization: `Bearer ${(await login(email('admin')).expect(200)).body.accessToken}` };
      const adult = { Authorization: `Bearer ${(await login(email('adult')).expect(200)).body.accessToken}` };
      const settingsPath = '/api/v1/settings';
      const inboxPath = '/api/v1/inbox';

      const currentSetting = (await http.get(settingsPath).set(admin).expect(200)).body;
      const off = (await http.put(settingsPath).set(admin).send({
        aiProvider: 'OFF', updatedAt: currentSetting.updatedAt,
      }).expect(200)).body;

      // When AI is OFF, Inbox reports aiReady=false and manual checks return 409 AI_NOT_CONFIGURED.
      const inboxOff = await http.get(inboxPath).set(adult).expect(200);
      expect(inboxOff.body.aiReady).toBe(false);
      await http.post(`${inboxPath}/ai-check`).set(adult).expect(409);
      await http.post(`${settingsPath}/ai/check-inbox`).set(admin).expect(409);

      // Validate bounds for aiModel, aiBatchSize (1..100), and aiRetryIntervalMinutes (0 or 5..1440).
      for (const badPayload of [
        { aiProvider: 'GEMINI', aiModel: ' , , ', updatedAt: off.updatedAt },
        { aiProvider: 'GEMINI', aiModel: 'gemini-a', aiBatchSize: 0, updatedAt: off.updatedAt },
        { aiProvider: 'GEMINI', aiModel: 'gemini-a', aiBatchSize: 101, updatedAt: off.updatedAt },
        { aiProvider: 'GEMINI', aiModel: 'gemini-a', aiRetryIntervalMinutes: 4, updatedAt: off.updatedAt },
        { aiProvider: 'GEMINI', aiModel: 'gemini-a', aiRetryIntervalMinutes: 1441, updatedAt: off.updatedAt },
      ]) {
        await http.put(settingsPath).set(admin).send(badPayload).expect(400);
      }

      const key = 'gemini-fallback-test-key';
      const merchant = `Fallback shop ${RUN}`;
      const batchItemNames = Array.from({ length: 25 }, (_, i) => `Batch item ${i} ${RUN}`);
      const retryItemName = `Periodic retry item ${RUN}`;
      const manualItemName = `Manual check item ${RUN}`;
      const dismissedItemName = `Dismissed item ${RUN}`;

      let mode: 'test' | 'fallback' | 'outage' | 'recover' | 'manual' = 'test';
      const requestedModels: string[] = [];
      const batchSizesSeen: number[] = [];

      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const body = JSON.parse(init?.body as string) as {
          model: string;
          messages: { role: string; content: string }[];
        };
        requestedModels.push(body.model);
        const userMessage = body.messages.find((m) => m.role === 'user')!.content;

        if (mode === 'test') {
          if (body.model === 'gemini-primary') return new Response('rate limit', { status: 429 });
          if (body.model === 'gemini-secondary') return Response.json({ choices: [{ message: { content: 'OK' } }] });
          return new Response('not found', { status: 404 });
        }

        if (mode === 'outage') {
          return new Response('overloaded', { status: 503 });
        }

        const parsed = JSON.parse(userMessage) as
          | { rawName: string; merchantName: string | null }
          | { groups: { merchantName: string | null; items: { index: number; rawName: string }[] }[] };
        const items = 'groups' in parsed
          ? parsed.groups.flatMap((group) => group.items.map((item) => ({ ...item, merchantName: group.merchantName })))
          : [{ index: 0, ...parsed }];
        batchSizesSeen.push(items.length);

        if (mode === 'fallback' && body.model === 'gemini-primary') {
          return new Response('quota exceeded', { status: 429 });
        }

        const classifyOne = (rawName: string) => {
          if (rawName === manualItemName && mode !== 'manual') return null;
          return {
            productName: `Classified ${rawName}`,
            categoryName: null,
            defaultUnit: 'PIECE',
            variant: null,
            confidence: 0.9,
          };
        };

        if (!('groups' in parsed)) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify(classifyOne(parsed.rawName)) } }],
          });
        }
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify(items.map((item) => ({
                index: item.index,
                classification: classifyOne(item.rawName),
              }))),
            },
          }],
        });
      });

      const ekasa = app.get(EkasaClient);
      const origEkasaFetch = ekasa.fetchFn;
      const receiptItemsByUid = new Map<string, string[]>();
      ekasa.fetchFn = (_url, init) => {
        const uid = (JSON.parse(init?.body as string) as { receiptId: string }).receiptId;
        const names = receiptItemsByUid.get(uid) ?? [];
        return Promise.resolve(Response.json({
          returnValue: 0,
          receipt: {
            receiptId: uid,
            ico: '55443322',
            issueDate: '22.04.2026 10:00:00',
            totalPrice: names.length,
            type: 'PD',
            organization: { ico: '55443322', name: merchant },
            items: names.map((name) => ({ name, itemType: 'K', quantity: 1, price: 1 })),
          },
        }));
      };

      try {
        // Test per-model connection results (partial success returns 200 with per-model status).
        const testRes = await http.post(`${settingsPath}/ai/test`).set(admin).send({
          aiProvider: 'GEMINI',
          aiModel: 'gemini-primary, gemini-secondary, gemini-missing',
          aiApiKey: key,
        }).expect(200);
        expect(testRes.body).toEqual({
          ok: true,
          models: [
            { model: 'gemini-primary', ok: false, error: 'AI_PROVIDER_UNAVAILABLE' },
            { model: 'gemini-secondary', ok: true },
            { model: 'gemini-missing', ok: false, error: 'AI_PROVIDER_REJECTED' },
          ],
        });

        const account = await prisma.account.create({
          data: { name: `Fallback account ${RUN}`, type: 'BANK', currency: 'EUR', openingDate: new Date('2026-01-01') },
        });
        const importReceipt = async (names: string[]) => {
          const qrPayload = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
          receiptItemsByUid.set(qrPayload, names);
          const res = await http.post('/api/v1/receipts').set(adult).send({ qrPayload, accountId: account.id }).expect(201);
          return prisma.receiptItem.findMany({ where: { receiptId: res.body.id as string }, orderBy: { position: 'asc' } });
        };

        // Import 25 unique items + 1 item that initially returns null + 1 item that user will dismiss.
        const initialLines = await importReceipt([...batchItemNames, manualItemName, dismissedItemName]);
        expect(initialLines).toHaveLength(27);

        // Enable Gemini with comma-separated models, default batch size (100), and 30m retry interval.
        mode = 'fallback';
        requestedModels.length = 0;
        batchSizesSeen.length = 0;
        const saved = await http.put(settingsPath).set(admin).send({
          aiProvider: 'GEMINI',
          aiModel: ' gemini-primary , gemini-secondary ',
          aiApiKey: key,
          aiBatchSize: 100,
          aiRetryIntervalMinutes: 30,
          updatedAt: off.updatedAt,
        }).expect(200);
        expect(saved.body).toMatchObject({
          aiProvider: 'GEMINI',
          aiModel: 'gemini-primary, gemini-secondary',
          aiBatchSize: 100,
          aiRetryIntervalMinutes: 30,
          aiReady: true,
        });

        // Inbox now reports aiReady=true.
        const inboxOn = await http.get(inboxPath).set(adult).expect(200);
        expect(inboxOn.body.aiReady).toBe(true);

        // Wait for all 26 classifiable items (25 batch + 1 dismissed) to receive suggestions in a single batch call via fallback.
        const initialLineIds = initialLines.map((line) => line.id);
        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({
            where: { entityId: { in: initialLineIds }, type: 'AI_SUGGESTION', status: 'OPEN' },
          })).toBe(26);
        }, { timeout: 8_000 });
        expect(requestedModels).toEqual(['gemini-primary', 'gemini-secondary', 'gemini-secondary']);
        expect(batchSizesSeen).toHaveLength(3);
        expect(batchSizesSeen[0]).toBe(18);
        expect(batchSizesSeen[1]).toBe(batchSizesSeen[0]);
        expect(batchSizesSeen[1]! + batchSizesSeen[2]!).toBeGreaterThanOrEqual(27);

        // Dismiss the dismissedItem suggestion so it reopens UNKNOWN_PRODUCT and must remain suppressed even after manual check.
        const dismissedLine = initialLines.find((line) => line.rawName === dismissedItemName)!;
        const dismissedSuggestion = await prisma.inboxItem.findUniqueOrThrow({
          where: { type_entityId: { type: 'AI_SUGGESTION', entityId: dismissedLine.id } },
        });
        await http.post(`${inboxPath}/${dismissedSuggestion.id}/dismiss`).set(adult).expect(200);

        // Simulate transient outage exhausting retries on a new receipt -> schedules aiRetryAfter.
        mode = 'outage';
        const [retryLine] = await importReceipt([retryItemName]);
        const retryInbox = await prisma.inboxItem.findUniqueOrThrow({
          where: { type_entityId: { type: 'UNKNOWN_PRODUCT', entityId: retryLine!.id } },
        });
        const aiSuggestions = app.get(AiSuggestionsService);
        await expect(
          aiSuggestions.processBatch([retryInbox.id], saved.body.updatedAt as string, new AbortController().signal, false),
        ).rejects.toMatchObject({ message: 'AI_PROVIDER_UNAVAILABLE', retryable: true });

        const afterOutage = await prisma.inboxItem.findUniqueOrThrow({ where: { id: retryInbox.id } });
        expect(afterOutage.payload).toMatchObject({
          aiAttemptedRevision: saved.body.updatedAt,
          aiRetryAfter: expect.any(String),
        });

        // Fast-forward aiRetryAfter into the past and verify periodic dispatchAiSuggestions() retries and succeeds.
        mode = 'recover';
        await prisma.inboxItem.update({
          where: { id: retryInbox.id },
          data: { payload: { aiAttemptedRevision: saved.body.updatedAt, aiRetryAfter: new Date(Date.now() - 60_000).toISOString() } },
        });
        const queues = app.get(QueueService);
        await queues.dispatchAiSuggestions(true);
        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({
            where: { entityId: retryLine!.id, type: 'AI_SUGGESTION', status: 'OPEN' },
          })).toBe(1);
        }, { timeout: 8_000 });

        // Manual "Check Inbox now" (as ADULT via /inbox/ai-check) re-checks the earlier null item without touching the dismissed item.
        mode = 'manual';
        const manualCheck = await http.post(`${inboxPath}/ai-check`).set(adult).expect(200);
        expect(manualCheck.body.queued).toBeGreaterThanOrEqual(1);
        const manualLine = initialLines.find((line) => line.rawName === manualItemName)!;
        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({
            where: { entityId: manualLine.id, type: 'AI_SUGGESTION', status: 'OPEN' },
          })).toBe(1);
        }, { timeout: 8_000 });
        expect(await prisma.inboxItem.findUniqueOrThrow({ where: { id: dismissedSuggestion.id } })).toMatchObject({
          status: 'DISMISSED',
        });

        // Setting aiRetryIntervalMinutes to 0 disables automatic periodic retries.
        const disabledRetry = await http.put(settingsPath).set(admin).send({
          aiProvider: 'GEMINI',
          aiRetryIntervalMinutes: 0,
          updatedAt: saved.body.updatedAt,
        }).expect(200);
        expect(disabledRetry.body.aiRetryIntervalMinutes).toBe(0);
      } finally {
        try {
          const current = (await http.get(settingsPath).set(admin).expect(200)).body;
          await http.put(settingsPath).set(admin).send({ aiProvider: 'OFF', updatedAt: current.updatedAt }).expect(200);
          await prisma.inboxItem.updateMany({
            where: { type: 'AI_SUGGESTION', status: 'OPEN' },
            data: { status: 'DISMISSED', resolvedAt: new Date() },
          });
        } finally {
          clearAiModelCooldowns();
          ekasa.fetchFn = origEkasaFetch;
          provider.mockRestore();
        }
      }
    }, 20_000);

    it('auto-creates bilingual AI categories on approval, reuses open suggestions/exact products with zero AI calls, and avoids sibling bulk errors', async () => {
      const http = request(server);
      const admin = { Authorization: `Bearer ${(await login(email('admin')).expect(200)).body.accessToken}` };
      const adult = { Authorization: `Bearer ${(await login(email('adult')).expect(200)).body.accessToken}` };
      const settingsPath = '/api/v1/settings';
      const inboxPath = '/api/v1/inbox';

      const currentSetting = (await http.get(settingsPath).set(admin).expect(200)).body;
      const off = (await http.put(settingsPath).set(admin).send({
        aiProvider: 'OFF', updatedAt: currentSetting.updatedAt,
      }).expect(200)).body;

      const merchant = `Bilingual Shop ${RUN}`;
      const existingProductName = `Local Exact Match ${RUN}`;
      const existingCategory = await prisma.category.create({
        data: { nameSk: `Doprava ${RUN}`, nameEn: `Transport ${RUN}` },
      });
      const existingProduct = await prisma.product.create({
        data: { name: existingProductName, categoryId: existingCategory.id, defaultUnit: 'PIECE' },
      });

      let aiFetchCalls = 0;
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        aiFetchCalls++;
        const body = JSON.parse(init?.body as string) as { messages: { role: string; content: string }[] };
        const user = JSON.parse(body.messages.find((m) => m.role === 'user')!.content) as {
          rawName?: string;
          groups?: { merchantName: string | null; items: { index: number; rawName: string }[] }[];
        };
        const classify = (rawName: string) => ({
          productName: `Benzín ${rawName}`,
          categoryName: `Pohonné hmoty ${RUN}`,
          categoryNameSk: `Pohonné hmoty ${RUN}`,
          categoryNameEn: `Fuel ${RUN}`,
          parentCategoryName: `Doprava ${RUN}`,
          defaultUnit: 'L',
          variant: { name: '1 L', sizeAmount: 1, sizeUnit: 'L' },
          confidence: 0.96,
        });
        if (!user.groups) {
          return Response.json({ choices: [{ message: { content: JSON.stringify(classify(user.rawName!)) } }] });
        }
        const items = user.groups.flatMap((group) => group.items);
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify(items.map((item) => ({ index: item.index, classification: classify(item.rawName) }))),
            },
          }],
        });
      });

      const ekasa = app.get(EkasaClient);
      const origEkasaFetch = ekasa.fetchFn;
      const itemsByUid = new Map<string, string[]>();
      ekasa.fetchFn = (_url, init) => {
        const uid = (JSON.parse(init?.body as string) as { receiptId: string }).receiptId;
        const names = itemsByUid.get(uid) ?? [];
        return Promise.resolve(Response.json({
          returnValue: 0,
          receipt: {
            receiptId: uid,
            ico: '77665544',
            issueDate: '23.04.2026 10:00:00',
            totalPrice: names.length,
            type: 'PD',
            organization: { ico: '77665544', name: merchant },
            items: names.map((name) => ({ name, itemType: 'K', quantity: 1, price: 1 })),
          },
        }));
      };

      try {
        const account = await prisma.account.create({
          data: { name: `Bilingual account ${RUN}`, type: 'BANK', currency: 'EUR', openingDate: new Date('2026-01-01') },
        });
        const uid1 = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
        const rawFuel = `Natural Ultra 95 ${RUN}`;
        itemsByUid.set(uid1, [rawFuel, existingProductName]);
        const r1 = await http.post('/api/v1/receipts').set(adult).send({ qrPayload: uid1, accountId: account.id }).expect(201);
        const r1Lines = await prisma.receiptItem.findMany({ where: { receiptId: r1.body.id as string }, orderBy: { position: 'asc' } });

        const enabled = await http.put(settingsPath).set(admin).send({
          aiProvider: 'GEMINI',
          aiModel: 'gemini-2.5-flash',
          aiApiKey: 'bilingual-test-key',
          updatedAt: off.updatedAt,
        }).expect(200);

        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({
            where: { entityId: { in: r1Lines.map((l) => l.id) }, type: 'AI_SUGGESTION', status: 'OPEN' },
          })).toBe(2);
        }, { timeout: 8_000 });

        // Exact local product match resolved without an AI call: only 1 AI call for rawFuel!
        expect(aiFetchCalls).toBe(1);
        const localSuggestion = await prisma.inboxItem.findUniqueOrThrow({
          where: { type_entityId: { type: 'AI_SUGGESTION', entityId: r1Lines[1]!.id } },
        });
        expect(localSuggestion.payload).toMatchObject({ productId: existingProduct.id, confidence: 1 });

        // A second receipt with different casing/whitespace reuses the open AI_SUGGESTION with 0 extra AI calls.
        const uid2 = `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
        itemsByUid.set(uid2, [`  ${rawFuel.toUpperCase()}  `]);
        const r2 = await http.post('/api/v1/receipts').set(adult).send({ qrPayload: uid2, accountId: account.id }).expect(201);
        const r2Lines = await prisma.receiptItem.findMany({ where: { receiptId: r2.body.id as string } });
        await app.get(QueueService).dispatchAiSuggestions(true);
        await vi.waitFor(async () => {
          expect(await prisma.inboxItem.count({
            where: { entityId: r2Lines[0]!.id, type: 'AI_SUGGESTION', status: 'OPEN' },
          })).toBe(1);
        }, { timeout: 8_000 });
        expect(aiFetchCalls).toBe(1);

        // Bulk resolve by confidence approves both lines cleanly (no false INBOX_ITEM_ALREADY_CLOSED) and auto-creates bilingual category.
        const bulk = await http.post(`${inboxPath}/bulk-resolve`).set(adult).send({ minimumConfidence: 0.9 }).expect(201);
        expect(bulk.body.every((entry: { success: boolean }) => entry.success)).toBe(true);

        const createdCategory = await prisma.category.findFirstOrThrow({
          where: { nameSk: `Pohonné hmoty ${RUN}`, deletedAt: null },
        });
        expect(createdCategory).toMatchObject({
          nameSk: `Pohonné hmoty ${RUN}`,
          nameEn: `Fuel ${RUN}`,
          parentId: existingCategory.id,
        });
        const fuelProduct = await prisma.product.findFirstOrThrow({
          where: { name: `Benzín ${rawFuel}` },
        });
        expect(fuelProduct.categoryId).toBe(createdCategory.id);
        expect(await prisma.inboxItem.count({
          where: { type: 'UNKNOWN_CATEGORY', entityId: fuelProduct.id, status: 'OPEN' },
        })).toBe(0);
      } finally {
        try {
          const current = (await http.get(settingsPath).set(admin).expect(200)).body;
          await http.put(settingsPath).set(admin).send({ aiProvider: 'OFF', updatedAt: current.updatedAt }).expect(200);
          await prisma.inboxItem.updateMany({
            where: { type: 'AI_SUGGESTION', status: 'OPEN' },
            data: { status: 'DISMISSED', resolvedAt: new Date() },
          });
        } finally {
          clearAiModelCooldowns();
          ekasa.fetchFn = origEkasaFetch;
          provider.mockRestore();
        }
      }
    }, 20_000);
  });

  describe('password change', () => {
    it('changes the password, revokes sessions and rejects the old password afterwards', async () => {
      const passwordHash = await hashPassword(PASSWORD);
      await prisma.user.create({ data: { email: email('pw'), passwordHash, role: 'ADULT' } });

      const { body } = await login(email('pw')).expect(200);
      const newPassword = 'a-brand-new-password-2';
      await request(server)
        .post('/api/v1/auth/password')
        .set('Authorization', `Bearer ${body.accessToken}`)
        .send({ currentPassword: PASSWORD, newPassword })
        .expect(204);

      await login(email('pw'), PASSWORD).expect(401);
      await login(email('pw'), newPassword).expect(200);
    });

    it('rejects a new password shorter than 12 characters', async () => {
      const { body } = await login(email('adult')).expect(200);
      await request(server)
        .post('/api/v1/auth/password')
        .set('Authorization', `Bearer ${body.accessToken}`)
        .send({ currentPassword: PASSWORD, newPassword: 'short' })
        .expect(400);
    });
  });
});
