import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { AppConfig } from '../src/config/app-config.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { QueueService } from '../src/queues/queue.service.js';
import { EkasaClient, ekasaDayKey } from '../src/receipts/ekasa.client.js';
import { MAX_IMAGE_BYTES } from '../src/receipts/image-qr.js';
import { configureApp } from '../src/setup.js';
import { qrPng } from './qr-png.js';

const API = '/api/v1';
const BATCH = `${API}/receipts/batch`;
const uid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
const foundUid = uid();
const missingUid = uid();
const transientUid = uid();
const afterPauseUid = uid();

describe('historical receipt import', () => {
  let app: INestApplication;
  let redis: Redis;
  let queue: Queue<{ batchItemId?: string }>;
  let accountId: string;
  let adminId: string;
  let admin: string;
  let adult: string;
  let child: string;
  const calls: { uid: string; time: number }[] = [];

  async function start() {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    configureApp(app);
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string')
        throw new Error('Expected a JSON lookup body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      const firstAttempt = !calls.some((call) => call.uid === receiptId);
      calls.push({ uid: receiptId, time: Date.now() });
      if (receiptId === missingUid) return Response.json({ returnValue: 1 });
      if (receiptId === transientUid && firstAttempt)
        return new Response(null, { status: 503 });
      return Response.json({
        returnValue: 0,
        receipt: {
          receiptId,
          ico: '11223344',
          issueDate: '15.03.2023 14:05:09',
          totalPrice: 2,
          type: 'PD',
          items: [
            {
              name: 'Historical receipt item',
              itemType: 'K',
              quantity: 1,
              price: 2,
            },
          ],
          organization: { ico: '11223344', name: 'Historical receipt shop' },
        },
      });
    };
    await app.init();
    await vi.waitFor(
      () => request(app.getHttpServer()).get(`${API}/ready`).expect(200),
      { timeout: 6_000 },
    );
  }

  const getBatch = (id: string, token = admin) =>
    request(app.getHttpServer())
      .get(`${BATCH}/${id}`)
      .auth(token, { type: 'bearer' });
  const submit = () =>
    request(app.getHttpServer())
      .post(BATCH)
      .auth(admin, { type: 'bearer' })
      .field('accountId', accountId);

  beforeAll(async () => {
    redis = new Redis(process.env.REDIS_URL!);
    queue = new Queue('receipts', {
      connection: redis,
      prefix: `monet-${process.env.DATABASE_SCHEMA}`,
    });
    await redis.del(ekasaDayKey());
    await start();
    const prisma = app.get(PrismaService);
    const password = 'integration-test-password-1';
    const passwordHash = await hashPassword(password);
    const signIn = async (role: 'ADMIN' | 'ADULT' | 'CHILD') => {
      const email = `batch-${randomUUID()}@test.invalid`;
      const user = await prisma.user.create({
        data: { email, role, passwordHash },
      });
      const login = await request(app.getHttpServer())
        .post(`${API}/auth/login`)
        .send({ email, password })
        .expect(200);
      return { id: user.id, token: login.body.accessToken as string };
    };
    const signedIn = await signIn('ADMIN');
    admin = signedIn.token;
    adminId = signedIn.id;
    adult = (await signIn('ADULT')).token;
    child = (await signIn('CHILD')).token;
    accountId = (
      await prisma.account.create({
        data: {
          name: 'Historical receipts',
          type: 'BANK',
          currency: 'EUR',
          openingDate: new Date('2023-01-01'),
        },
      })
    ).id;
  }, 12_000);

  afterAll(async () => {
    await app?.close();
    await queue?.close();
    await redis?.del(ekasaDayKey());
    redis?.disconnect();
  });

  it('returns an ID before upload, recovers the job, and reports independent outcomes with Inbox links', async () => {
    const [foundPhoto, missingPhoto, transientPhoto] = await Promise.all(
      [foundUid, missingUid, transientUid].map(qrPng),
    );
    const {
      body: { jobId },
    } = await request(app.getHttpServer())
      .post(`${BATCH}/start`)
      .auth(admin, { type: 'bearer' })
      .send({ accountId })
      .expect(202);
    expect(typeof jobId).toBe('string');
    expect((await getBatch(jobId).expect(200)).body).toMatchObject({
      jobId,
      status: 'AWAITING_UPLOAD',
      total: 0,
      items: [],
    });
    const upload = (token = admin) =>
      request(app.getHttpServer())
        .post(BATCH)
        .query({ jobId })
        .auth(token, { type: 'bearer' });
    await upload(adult).attach('images', foundPhoto, 'starý.png').expect(404);
    await upload().attach('wrongField', foundPhoto, 'starý.png').expect(400);
    expect((await getBatch(jobId).expect(200)).body.status).toBe(
      'AWAITING_UPLOAD',
    );

    vi.spyOn(app.get(QueueService), 'enqueueBatchItems').mockRejectedValueOnce(
      new Error('Queue unavailable'),
    );
    await upload()
      .attach('images', foundPhoto, 'starý.png')
      .attach('images', missingPhoto, 'missing.png')
      .attach('images', foundPhoto, 'duplicate.png')
      .attach('images', transientPhoto, 'transient.png')
      .attach('images', Buffer.from('not an image'), 'unsupported.png')
      .attach('images', Buffer.alloc(MAX_IMAGE_BYTES + 1), 'too-big.png')
      .expect(202, { jobId });
    await upload()
      .attach('images', foundPhoto, 'starý.png')
      .expect(202, { jobId });
    expect(calls).toHaveLength(0);
    const accepted = (await getBatch(jobId).expect(200)).body;
    expect(accepted.counts).toEqual({
      pending: 4,
      imported: 0,
      failed: 2,
      duplicates: 0,
      notFound: 0,
    });
    await getBatch(jobId, adult).expect(404);
    await getBatch(jobId, child).expect(403);

    await app.close();
    await start();
    const report = await vi.waitFor(
      async () => {
        const result = (await getBatch(jobId).expect(200)).body;
        expect(result.status).toBe('COMPLETED');
        return result;
      },
      { timeout: 15_000 },
    );
    expect(report.counts).toEqual({
      pending: 0,
      imported: 2,
      failed: 3,
      duplicates: 1,
      notFound: 1,
    });
    expect(
      report.items.map(
        ({
          fileName,
          status,
          failureReason,
        }: {
          fileName: string;
          status: string;
          failureReason: string | null;
        }) => [fileName, status, failureReason],
      ),
    ).toEqual([
      ['starý.png', 'IMPORTED', null],
      ['missing.png', 'FAILED', 'FS_NOT_FOUND'],
      ['duplicate.png', 'DUPLICATE', null],
      ['transient.png', 'IMPORTED', null],
      ['unsupported.png', 'FAILED', 'UNSUPPORTED_IMAGE_TYPE'],
      ['too-big.png', 'FAILED', 'PAYLOAD_TOO_LARGE'],
    ]);
    expect(JSON.stringify(report)).not.toContain(foundUid);
    expect(calls.map((call) => call.uid)).toEqual([
      foundUid,
      missingUid,
      transientUid,
      transientUid,
    ]);
    expect(
      calls
        .slice(1)
        .every((call, index) => call.time - calls[index]!.time >= 980),
    ).toBe(true);

    const prisma = app.get(PrismaService);
    const uploads = await prisma.auditLog.findMany({
      where: { entityId: jobId, action: 'receipt_batch.upload' },
      select: { after: true },
    });
    expect(uploads).toEqual([{ after: { fileCount: 6 } }]);
    const transactions = await prisma.transaction.findMany({
      where: { createdBy: adminId, accountId },
    });
    expect(transactions).toHaveLength(2);
    expect(
      transactions.every((item) =>
        item.occurredOn.toISOString().startsWith('2023-03-15'),
      ),
    ).toBe(true);
    expect(report.items[2].originalReceiptId).toBe(report.items[0].receiptId);
    expect(report.items[4].receiptId).toBeNull();
    expect(
      await prisma.receiptImportBatchItem.count({
        where: { batchId: jobId, uid: { not: null } },
      }),
    ).toBe(0);

    const inboxUrl = `${API}/inbox?receiptBatchId=${jobId}`;
    const { body: inbox } = await request(app.getHttpServer())
      .get(inboxUrl)
      .auth(admin, { type: 'bearer' })
      .expect(200);
    expect(inbox.items).toHaveLength(3);
    expect(inbox.counts).toEqual({ FAILED_IMPORT: 1, UNREADABLE_QR: 2 });
    expect(inbox.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: report.items[1].inboxItem.id,
          type: 'FAILED_IMPORT',
          entityId: report.items[1].receiptId,
        }),
        expect.objectContaining({
          type: 'UNREADABLE_QR',
          payload: {
            fileName: 'too-big.png',
            reason: 'PAYLOAD_TOO_LARGE',
            uploadedBy: adminId,
          },
        }),
      ]),
    );
    const { body: typed } = await request(app.getHttpServer())
      .get(`${inboxUrl}&type=FAILED_IMPORT`)
      .auth(admin, { type: 'bearer' })
      .expect(200);
    expect(typed.total).toBe(1);
    expect(typed.counts).toEqual(inbox.counts);
    await request(app.getHttpServer())
      .get(inboxUrl)
      .auth(adult, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`${API}/inbox/${report.items[1].inboxItem.id}/resolve`)
      .auth(admin, { type: 'bearer' })
      .send({})
      .expect(409, {
        error: 'RECEIPT_RETRY_FAILED',
        message: 'The receipt could not be imported',
        reason: 'FS_NOT_FOUND',
      });
    expect(
      (await getBatch(jobId).expect(200)).body.items[1].inboxItem.status,
    ).toBe('OPEN');
  }, 25_000);

  it('reports the daily pause and completes the same item when the allowance returns', async () => {
    const key = ekasaDayKey();
    await redis.set(key, app.get(AppConfig).get('EKASA_DAILY_CAP'), 'EX', 120);
    const before = calls.length;
    const photo = await qrPng(afterPauseUid);
    const {
      body: { jobId },
    } = await submit().attach('images', photo, 'after-pause.png').expect(202);
    const paused = await vi.waitFor(
      async () => {
        const result = (await getBatch(jobId).expect(200)).body;
        expect(result.status).toBe('PAUSED');
        return result;
      },
      { timeout: 5_000 },
    );
    expect(paused.pause.reason).toBe('DAILY_LIMIT');
    expect(Date.parse(paused.pause.resumeAt)).toBeGreaterThan(Date.now());
    expect(calls).toHaveLength(before);
    const id = paused.items[0].id as string;
    const job = await vi.waitFor(async () => {
      const found = await queue.getJob(`batch-item-${id}`);
      expect(await found?.getState()).toBe('delayed');
      return found!;
    });
    // The midnight calculation has its own clock-controlled unit test. Here, advance the stored due date.
    await app.get(PrismaService).receiptImportBatchItem.update({
      where: { id },
      data: { resumeAt: new Date(0) },
    });
    await redis.del(key);
    await job.promote();
    await vi.waitFor(
      async () => {
        const report = (await getBatch(jobId).expect(200)).body;
        expect(report.counts).toMatchObject({
          imported: 1,
          failed: 0,
          pending: 0,
        });
        expect(report.items[0].receiptId).toBe(paused.items[0].receiptId);
      },
      { timeout: 5_000 },
    );
    expect(calls.slice(before).map((call) => call.uid)).toEqual([
      afterPauseUid,
    ]);
  }, 15_000);
  it('resumes a 400-photo submission by position and imports the final chunk after safe acknowledgement', async () => {
    const activeUid = uid();
    const photoRetryUid = uid();
    const lastUid = uid();
    const inspection = await request(app.getHttpServer()).post(`${BATCH}/inspect`).auth(admin, { type: 'bearer' })
      .send({ codes: [activeUid, foundUid] }).expect(200);
    expect(inspection.body.existing).toEqual([foundUid]);
    const draft = { submissionKey: randomUUID(), expectedCount: 400, affectsBalance: false };
    const begin = () => request(app.getHttpServer()).post(`${BATCH}/drafts`).auth(admin, { type: 'bearer' }).send(draft).expect(201);
    const { body: started } = await begin();
    expect((await begin()).body).toMatchObject({ jobId: started.jobId, safeToClose: false });
    const jobId = started.jobId as string;
    const save = (positions: { position: number; fileName: string; code?: string; duplicateOfPosition?: number }[]) =>
      request(app.getHttpServer()).put(`${BATCH}/${jobId}/positions`).auth(admin, { type: 'bearer' }).send({ positions });
    const finalize = () => request(app.getHttpServer()).post(`${BATCH}/${jobId}/finalize`).auth(admin, { type: 'bearer' });
    const positions = Array.from({ length: 398 }, (_, index) => ({ position: index + 1, fileName: `receipt-${index + 1}.png` }));
    const first = [{ ...positions[0]!, code: activeUid }, { ...positions[1]!, duplicateOfPosition: 1 }, ...positions.slice(2, 75)];
    await save(first).expect(200);
    await finalize().expect(409);
    expect((await getBatch(jobId).expect(200)).body).toMatchObject({
      status: 'UPLOAD_INCOMPLETE', safeToClose: false, total: 400, draft: { savedPositions: first.map((row) => row.position) },
    });
    await getBatch(jobId, adult).expect(404);
    expect(calls.some((entry) => entry.uid === activeUid)).toBe(false);

    // Resume, including a retried acknowledgement and one selected server photo retry.
    await save(first).expect(200);
    for (let offset = 75; offset < positions.length; offset += 75) await save(positions.slice(offset, offset + 75)).expect(200);
    await request(app.getHttpServer()).post(`${BATCH}?jobId=${jobId}&position=399`).auth(admin, { type: 'bearer' })
      .attach('images', await qrPng(photoRetryUid), 'receipt-399.png').expect(202);
    await finalize().expect(409);
    await save([{ position: 400, fileName: 'receipt-400.png', code: lastUid }]).expect(200);
    await finalize().expect(202, { jobId, safeToClose: true });
    await finalize().expect(202, { jobId, safeToClose: true });
    await vi.waitFor(async () => {
      const result = (await getBatch(jobId).expect(200)).body;
      expect(result.status).toBe('COMPLETED');
      expect(result.counts).toMatchObject({ imported: 3, duplicates: 1, failed: 396 });
      expect(result.decisions).toMatchObject([{ count: 3, amount: '6.00', coverage: 1 }]);
    }, { timeout: 15_000, interval: 500 });
    expect(calls.filter((entry) => entry.uid === lastUid)).toHaveLength(1);
    const { body: report } = await getBatch(jobId).expect(200);
    const receiptId = report.items[399].receiptId as string;
    const auth = (url: string) => request(app.getHttpServer()).get(url).auth(admin, { type: 'bearer' });
    async function assign(id: string, accountId: string) {
      const { body: inbox } = await auth(`${API}/inbox?receiptId=${id}&type=ACCOUNT_REQUIRED`).expect(200);
      await request(app.getHttpServer()).post(`${API}/inbox/${inbox.items[0].id}/resolve`).auth(admin, { type: 'bearer' }).send({ accountId }).expect(200);
    }
    await assign(receiptId, accountId);
    const prisma = app.get(PrismaService);
    const later = await prisma.account.create({ data: {
      name: 'Fixture with later opening date', type: 'BANK', currency: 'EUR', openingDate: new Date('2023-04-01'),
    } });
    await assign(report.items[398].receiptId, later.id);
    const { body: receipt } = await auth(`${API}/receipts/${receiptId}`).expect(200);
    expect(receipt).toMatchObject({ affectsBalance: false, transactionId: expect.any(String) });
    const { body: assigned } = await getBatch(jobId).expect(200);
    expect(assigned.openingDates).toMatchObject({ since: 1, before: 1, unassigned: 1 });
    await request(app.getHttpServer()).put(`${BATCH}/${jobId}/balance-impact`).auth(admin, { type: 'bearer' })
      .send({ affectsBalance: true }).expect(200);
    const { body: expense } = await auth(`${API}/transactions/${receipt.transactionId}`).expect(200);
    expect(expense.affectsBalance).toBe(true);
  }, 30_000);

});
