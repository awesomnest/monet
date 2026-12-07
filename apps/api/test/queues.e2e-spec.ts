import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { backupId } from '../src/backup/backup-files.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';
const PASSWORD = 'integration-test-password-1';
const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;

describe('background jobs (integration)', () => {
  let app: INestApplication;
  let secondApp: INestApplication;
  let prisma: PrismaService;
  let connection: Redis;
  let receiptQueue: Queue;
  let backupQueue: Queue;
  let rateQueue: Queue;
  let admin: { id: string; email: string };
  let adult: { email: string };
  let stale: { id: string; uid: string };
  let permanentFailure: { id: string; uid: string };
  let fresh: { id: string; uid: string };
  const calls = new Map<string, number>();

  async function createApp() {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const instance = module.createNestApplication();
    configureApp(instance);
    instance.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON lookup body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      const count = (calls.get(receiptId) ?? 0) + 1;
      calls.set(receiptId, count);
      if (receiptId === permanentFailure.uid) return new Response(null, { status: 404 });
      if (count === 1) return new Response(null, { status: 503 });
      return Response.json({ returnValue: 0, receipt: {
        receiptId, ico: '99872752', issueDate: '15.03.2026 14:05:09', totalPrice: 2, type: 'PD',
        items: [{ name: 'Recovery test item', itemType: 'K', quantity: 1, price: 2 }],
        organization: { ico: '99872752', name: 'Recovery test shop' },
      } });
    };
    return instance;
  }

  beforeAll(async () => {
    connection = new Redis(process.env.REDIS_URL!);
    const prefix = `monet-${process.env.DATABASE_SCHEMA}`;
    receiptQueue = new Queue('receipts', { prefix, connection });
    backupQueue = new Queue('backup', { prefix, connection });
    rateQueue = new Queue('exchange-rates', { prefix, connection });
    await receiptQueue.pause();

    app = await createApp();
    prisma = app.get(PrismaService);
    const passwordHash = await hashPassword(PASSWORD);
    admin = await prisma.user.create({ data: {
      email: `queue-admin-${randomUUID()}@test.invalid`, role: 'ADMIN', passwordHash,
    } });
    adult = await prisma.user.create({ data: {
      email: `queue-adult-${randomUUID()}@test.invalid`, role: 'ADULT', passwordHash,
    } });
    const account = await prisma.account.create({ data: {
      name: 'Queue integration', type: 'BANK', currency: 'EUR', openingDate: new Date('2026-01-01'),
    } });
    const base = { accountId: account.id, importedBy: admin.id };
    const updatedAt = new Date(Date.now() - 16 * 60_000);
    stale = await prisma.receipt.create({ data: { ...base, uid: uid(), status: 'PROCESSING', updatedAt } });
    permanentFailure = await prisma.receipt.create({ data: { ...base, uid: uid(), status: 'NEW', updatedAt } });
    fresh = await prisma.receipt.create({ data: { ...base, uid: uid(), status: 'PROCESSING' } });
    secondApp = await createApp();
    await Promise.all([app.init(), secondApp.init()]);
    await vi.waitFor(async () => {
      await Promise.all([app, secondApp].map((instance) =>
        request(instance.getHttpServer()).get(`${API}/ready`).expect(200)));
    }, { timeout: 6_000 });
  }, 12_000);

  afterAll(async () => {
    await Promise.all([app?.close(), secondApp?.close()]);
    await Promise.all([receiptQueue?.close(), backupQueue?.close(), rateQueue?.close()]);
    connection?.disconnect();
  });

  it('deduplicates recovery across two startups and retries without adding another transaction', async () => {
    expect(await receiptQueue.getGlobalConcurrency()).toBe(1);
    const scheduled = (await receiptQueue.getWaiting()).filter((job) => job.name === 'recover-receipt');
    const queuedReceipts = scheduled.map((job) => job.data.receiptId as string).sort();
    expect(queuedReceipts).toEqual([stale.id, permanentFailure.id].sort());
    expect(scheduled.every((job) => job.opts.attempts === 5)).toBe(true);
    await receiptQueue.resume();

    await vi.waitFor(async () => {
      const [recovered, failed] = await Promise.all([stale, permanentFailure].map(({ id }) =>
        prisma.receipt.findUniqueOrThrow({ where: { id }, include: { transaction: true } })));
      expect(recovered.status).toBe('NEEDS_REVIEW');
      expect(recovered.transaction?.type).toBe('EXPENSE');
      expect(failed.status).toBe('FAILED');
      expect(failed.failureReason).toBe('FS_NOT_FOUND');
      expect(failed.transaction).toBeNull();
      const failures = await receiptQueue.getFailed();
      expect(failures.filter((job) => job.data.receiptId === permanentFailure.id)).toHaveLength(1);
    }, { timeout: 12_000 });
    expect(calls.get(stale.uid)).toBe(2);
    expect(calls.get(permanentFailure.uid)).toBe(1);
    expect(calls.has(fresh.uid)).toBe(false);
    expect(await prisma.transaction.count({ where: { receiptId: stale.id } })).toBe(1);
    expect(await prisma.auditLog.count({
      where: { entityId: stale.id, actorId: admin.id, action: 'receipt.import' },
    })).toBe(1);
    expect(await prisma.inboxItem.count({
      where: { entityId: permanentFailure.id, type: 'FAILED_IMPORT', status: 'OPEN' },
    })).toBe(1);
  }, 15_000);

  it('shows terminal failures to administrators and hides job payloads', async () => {
    const http = request(app.getHttpServer());
    const signIn = async (email: string) => (await http.post(`${API}/auth/login`)
      .send({ email, password: PASSWORD }).expect(200)).body.accessToken as string;
    const adminToken = await signIn(admin.email);
    const adultToken = await signIn(adult.email);
    await http.get(`${API}/settings/failed-jobs`).set('Authorization', `Bearer ${adultToken}`).expect(403);
    const result = await http.get(`${API}/settings/failed-jobs`).set('Authorization', `Bearer ${adminToken}`).expect(200);
    const failures = result.body.filter((failure: { id: string }) => failure.id.startsWith(`recover-${permanentFailure.id}-`));
    expect(failures).toEqual([{
      id: expect.any(String), queue: 'receipts', finishedAt: expect.any(String), reason: 'FS_NOT_FOUND',
    }]);
  });

  it('restricts backup history, triggers, downloads and restores to administrators', async () => {
    const http = request(app.getHttpServer());
    const signIn = async (email: string) => (await http.post(`${API}/auth/login`)
      .send({ email, password: PASSWORD }).expect(200)).body.accessToken as string;
    const adultAuth = `Bearer ${await signIn(adult.email)}`;
    const adminAuth = `Bearer ${await signIn(admin.email)}`;
    const id = backupId('MANUAL');
    const path = `${API}/backups`;
    await http.get(path).expect(401);
    await http.get(path).set('Authorization', adultAuth).expect(403);
    await http.post(path).set('Authorization', adultAuth).expect(403);
    await http.get(`${path}/${id}/download`).set('Authorization', adultAuth).expect(403);
    await http.post(`${path}/${id}/restore`).set('Authorization', adultAuth).expect(403);
    const list = await http.get(path).set('Authorization', adminAuth).expect('Cache-Control', 'no-store').expect(200);
    expect(list.body).toMatchObject({ backups: expect.any(Array) });
    await http.get(`${path}/${id}/download`).set('Authorization', adminAuth).expect(404);
    await http.post(`${path}/${id}/restore`).set('Authorization', adminAuth).expect(404);
  });

  it('keeps one schedule per task and cleans expired tokens without losing live-family replay history', async () => {
    expect(await rateQueue.getJobSchedulers()).toEqual([
      expect.objectContaining({ key: 'ecb-daily', pattern: '0 30 16 * * *', tz: 'Europe/Bratislava' }),
    ]);
    expect(await backupQueue.getJobSchedulers()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'daily-backup', pattern: '0 3 * * *', tz: 'Europe/Bratislava' }),
      expect.objectContaining({ key: 'cleanup-refresh-tokens', pattern: '0 4 * * *', tz: 'Europe/Bratislava' }),
      expect.objectContaining({ key: 'process-recurring-rules', pattern: '0 6 * * *', tz: 'Europe/Bratislava' }),
    ]));
    expect(await backupQueue.getJobSchedulersCount()).toBe(3);

    const expiredAt = new Date(Date.now() - 60_000);
    const activeUntil = new Date(Date.now() + 60_000);
    const activeFamily = randomUUID();
    const token = (familyId: string, expiresAt: Date, usedAt?: Date) => prisma.refreshToken.create({
      data: {
        familyId, expiresAt, usedAt, userId: admin.id,
        tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
      },
    });
    const expired = await token(randomUUID(), expiredAt);
    const marker = await token(activeFamily, expiredAt, expiredAt);
    const live = await token(activeFamily, activeUntil);
    const cleanup = await backupQueue.add('cleanup-refresh-tokens', {});
    await vi.waitFor(async () => { expect(await cleanup.getState()).toBe('completed'); }, { timeout: 5_000 });
    expect(await prisma.refreshToken.findMany({
      where: { id: { in: [expired.id, marker.id, live.id] } }, select: { id: true },
    })).toEqual(expect.arrayContaining([{ id: marker.id }, { id: live.id }]));
    expect(await prisma.refreshToken.findUnique({ where: { id: expired.id } })).toBeNull();
  }, 10_000);

  it('refreshes ECB rates idempotently and skips the download when offline', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
      'CURRENCY,CURRENCY_DENOM,TIME_PERIOD,OBS_VALUE\nCZK,EUR,2026-03-01,24.52\n',
    ));
    try {
      for (let pass = 0; pass < 2; pass++) {
        const refresh = await rateQueue.add('refresh-ecb', {});
        await vi.waitFor(async () => { expect(await refresh.getState()).toBe('completed'); }, { timeout: 5_000 });
      }
      const where = { currency: 'CZK' as const, rateDate: new Date('2026-03-01'), source: 'ECB' as const };
      expect(await prisma.exchangeRate.count({ where })).toBe(1);
      const rate = await prisma.exchangeRate.findFirstOrThrow({ where });
      expect(rate.rate.toString()).toBe('24.52');
      fetch.mockRejectedValueOnce(new TypeError('fetch failed', {
        cause: Object.assign(new Error('No internet route'), { code: 'ENETUNREACH' }),
      }));
      const offline = await rateQueue.add('refresh-ecb', {});
      await vi.waitFor(async () => { expect(await offline.getState()).toBe('completed'); }, { timeout: 5_000 });
      expect((await rateQueue.getJob(offline.id!))?.returnvalue).toEqual({ status: 'skipped', reason: 'OFFLINE' });
      expect(await rateQueue.getFailedCount()).toBe(0);
    } finally {
      fetch.mockRestore();
    }
  }, 20_000);
});
