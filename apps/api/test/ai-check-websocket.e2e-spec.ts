import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { clearAiModelCooldowns } from '../src/ai/ai-provider.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';
import type { AiCheckSnapshot } from '../src/ai/ai-check-realtime.service.js';

const RUN = `ws${Date.now()}`;
const PASSWORD = 'integration-test-password-1';
const email = (name: string) => `${name}.${RUN}@test.invalid`;

function waitForMessages(ws: WebSocket, messages: Record<string, unknown>[], predicate: () => boolean, timeoutMs = 8_000) {
  return vi.waitFor(() => {
    expect(predicate()).toBe(true);
  }, { timeout: timeoutMs }).then(() => messages);
}

describe('AI Inbox Check WebSocket (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let wsUrl: string;
  const openSockets: WebSocket[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    wsUrl = `ws://127.0.0.1:${address.port}/api/v1/inbox/ai-check/ws`;
    prisma = app.get(PrismaService);
  });

  afterEach(() => {
    for (const socket of openSockets.splice(0)) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.terminate();
      }
    }
    vi.restoreAllMocks();
    clearAiModelCooldowns();
  });

  afterAll(async () => {
    await app?.close();
  });

  function connectSocket(headers?: Record<string, string>) {
    const messages: Record<string, unknown>[] = [];
    const ws = new WebSocket(wsUrl, { headers });
    ws.on('error', () => undefined);
    openSockets.push(ws);
    ws.on('message', (data) => {
      try {
        const text = typeof data === 'string'
          ? data
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.from(data).toString('utf8');
        messages.push(JSON.parse(text) as Record<string, unknown>);
      } catch {
        // ignore non-json in test helper
      }
    });
    return { ws, messages };
  }

  it('enforces authentication and streams live processed/suggested/rejected states scoped by account access', async () => {
    const passwordHash = await hashPassword(PASSWORD);
    const [adminUser, adultA, adultB, childUser] = await Promise.all([
      prisma.user.create({ data: { email: email('admin'), passwordHash, role: 'ADMIN' } }),
      prisma.user.create({ data: { email: email('adult-a'), passwordHash, role: 'ADULT' } }),
      prisma.user.create({ data: { email: email('adult-b'), passwordHash, role: 'ADULT' } }),
      prisma.user.create({ data: { email: email('child'), passwordHash, role: 'CHILD' } }),
    ]);

    const personA = await prisma.person.create({ data: { name: `Person A ${RUN}`, userId: adultA.id } });
    const personB = await prisma.person.create({ data: { name: `Person B ${RUN}`, userId: adultB.id } });
    const accountA = await prisma.account.create({
      data: {
        name: `Private A ${RUN}`,
        type: 'BANK',
        currency: 'EUR',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: [{ personId: personA.id }] },
      },
    });
    await prisma.account.create({
      data: {
        name: `Private B ${RUN}`,
        type: 'BANK',
        currency: 'EUR',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: [{ personId: personB.id }] },
      },
    });

    const http = request(baseUrl);
    const [adminLogin, aLogin, bLogin, childLogin] = await Promise.all([
      http.post('/api/v1/auth/login').send({ email: adminUser.email, password: PASSWORD }).expect(200),
      http.post('/api/v1/auth/login').send({ email: adultA.email, password: PASSWORD }).expect(200),
      http.post('/api/v1/auth/login').send({ email: adultB.email, password: PASSWORD }).expect(200),
      http.post('/api/v1/auth/login').send({ email: childUser.email, password: PASSWORD }).expect(200),
    ]);
    const adminToken = adminLogin.body.accessToken as string;
    const tokenA = aLogin.body.accessToken as string;
    const tokenB = bLogin.body.accessToken as string;
    const childToken = childLogin.body.accessToken as string;

    // 1. Cross-origin WebSocket upgrades are rejected cleanly.
    await new Promise<void>((resolve) => {
      const evil = new WebSocket(wsUrl, { headers: { Origin: 'https://evil.example' } });
      evil.on('error', () => undefined);
      evil.once('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403);
        resolve();
      });
    });

    // 2. CHILD users cannot connect to inbox AI check WebSocket.
    const childConn = connectSocket();
    await new Promise<void>((resolve) => {
      childConn.ws.once('open', () => {
        childConn.ws.send(JSON.stringify({ type: 'auth', token: childToken }));
      });
      childConn.ws.once('close', (code) => {
        expect(code).toBe(4401);
        resolve();
      });
    });

    // 3. Configure AI provider & seed receipt items in private Account A.
    const settingsBefore = (await http.get('/api/v1/settings').set('Authorization', `Bearer ${adminToken}`).expect(200)).body;
    let rejectNext = false;
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!target.includes('127.0.0.1')) {
        if (rejectNext) {
          return new Response('Forbidden', { status: 403 });
        }
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          messages?: { role: string; content: string }[];
        };
        const userMsg = JSON.parse(body.messages?.[1]?.content ?? '{}') as {
          rawName?: string;
          groups?: { items: { index: number; rawName: string }[] }[];
        };
        if (typeof userMsg.rawName === 'string') {
          const single = userMsg.rawName.includes('MLIEKO')
            ? { productName: `Whole Milk ${RUN}`, categoryName: `Mliecne ${RUN}`, confidence: 0.94 }
            : null;
          return Response.json({
            choices: [{ message: { content: JSON.stringify(single) } }],
          });
        }
        const items = (userMsg.groups ?? []).flatMap((group) => group.items);
        const payload = items.map((item) => ({
          index: item.index,
          classification: item.rawName.includes('MLIEKO')
            ? { productName: `Whole Milk ${RUN}`, categoryName: `Mliecne ${RUN}`, confidence: 0.94 }
            : null,
        }));
        return Response.json({
          choices: [{ message: { content: JSON.stringify(payload) } }],
        });
      }
      return realFetch(input, init);
    }));

    const category = await prisma.category.create({
      data: { nameSk: `Mliecne ${RUN}`, nameEn: 'Dairy' },
    });
    const receipt = await prisma.receipt.create({
      data: {
        uid: `O-${randomUUID().replaceAll('-', '').toUpperCase()}`,
        status: 'NEEDS_REVIEW',
        accountId: accountA.id,
        importedBy: adultA.id,
        items: {
          create: [
            { position: 1, itemType: 'Kladná', rawName: `MLIEKO WS ${RUN}`, quantity: '1', unitPrice: '1.20', totalPrice: '1.20', kind: 'ITEM' },
            { position: 2, itemType: 'Kladná', rawName: `MYSTERY WS ${RUN}`, quantity: '1', unitPrice: '2.50', totalPrice: '2.50', kind: 'ITEM' },
          ],
        },
      },
      include: { items: true },
    });
    for (const line of receipt.items) {
      await prisma.inboxItem.create({
        data: { type: 'UNKNOWN_PRODUCT', entityType: 'RECEIPT_ITEM', entityId: line.id, status: 'OPEN' },
      });
    }

    const updatedSettings = await http.put('/api/v1/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        aiProvider: 'OPENAI',
        aiModel: 'gpt-4o-mini',
        aiApiKey: 'test-key-ws',
        aiBatchSize: 50,
        updatedAt: settingsBefore.updatedAt,
      })
      .expect(200);

    try {
      const connA = connectSocket();
      const connB = connectSocket();
      await Promise.all([
        new Promise<void>((resolve) => connA.ws.once('open', () => {
          connA.ws.send(JSON.stringify({ type: 'auth', token: tokenA }));
          resolve();
        })),
        new Promise<void>((resolve) => connB.ws.once('open', () => {
          connB.ws.send(JSON.stringify({ type: 'auth', token: tokenB }));
          resolve();
        })),
      ]);

      await waitForMessages(connA.ws, connA.messages, () =>
        connA.messages.some((m) => m.type === 'auth_ok') &&
        connA.messages.some((m) => m.type === 'ai_check_snapshot'),
      );
      await waitForMessages(connB.ws, connB.messages, () =>
        connB.messages.some((m) => m.type === 'auth_ok') &&
        connB.messages.some((m) => m.type === 'ai_check_snapshot'),
      );

      // Wait for initial auto-dispatch on settings update (so MYSTERY WS is open for manual retry) or clear any in-flight.
      await vi.waitFor(async () => {
        expect(await prisma.inboxItem.count({
          where: { entityId: receipt.items[0]!.id, type: 'AI_SUGGESTION', status: 'OPEN' },
        })).toBe(1);
      }, { timeout: 8_000 });

      // Reopen line 1 & clear line 2 payload so manual trigger processes both via POST /inbox/ai-check.
      await prisma.inboxItem.deleteMany({
        where: { entityId: receipt.items[0]!.id, type: 'AI_SUGGESTION' },
      });
      await prisma.inboxItem.updateMany({
        where: { entityId: { in: receipt.items.map((item) => item.id) }, type: 'UNKNOWN_PRODUCT' },
        data: { status: 'OPEN', resolvedAt: null, payload: {} },
      });

      // Trigger manual check as Adult A
      const checkRes = await http.post('/api/v1/inbox/ai-check')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(200);
      expect(checkRes.body.queued).toBeGreaterThanOrEqual(2);

      // Adult A receives live COMPLETED snapshot with suggested + unmatched counts and recent items.
      await waitForMessages(connA.ws, connA.messages, () => {
        const snapshots = connA.messages.filter((m) => m.type === 'ai_check_snapshot') as unknown as AiCheckSnapshot[];
        return snapshots.some((s) => s.runId === checkRes.body.runId && s.status === 'COMPLETED');
      });

      const lastA = [...connA.messages]
        .reverse()
        .find((m) => m.type === 'ai_check_snapshot' && m.runId === checkRes.body.runId) as unknown as AiCheckSnapshot;
      expect(lastA.counts.total).toBeGreaterThanOrEqual(2);
      expect(lastA.counts.suggested).toBeGreaterThanOrEqual(1);
      expect(lastA.counts.unmatched).toBeGreaterThanOrEqual(1);
      expect(lastA.recentItems.some((item) => item.rawName === `MLIEKO WS ${RUN}` && item.state === 'SUGGESTED')).toBe(true);
      expect(lastA.recentItems.some((item) => item.rawName === `MYSTERY WS ${RUN}` && item.state === 'UNMATCHED')).toBe(true);

      // GET /inbox/ai-check/status returns matching account-scoped snapshot.
      const statusA = await http.get('/api/v1/inbox/ai-check/status')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(200);
      expect(statusA.body.counts.suggested).toBeGreaterThanOrEqual(1);

      // Adult B has NO read access to Account A, so Adult B never receives Adult A's items or counts.
      const statusB = await http.get('/api/v1/inbox/ai-check/status')
        .set('Authorization', `Bearer ${tokenB}`)
        .expect(200);
      expect(statusB.body.recentItems.some((item: { rawName: string }) => item.rawName.includes(RUN))).toBe(false);
      const bSnapshots = connB.messages.filter((m) => m.type === 'ai_check_snapshot') as unknown as AiCheckSnapshot[];
      expect(bSnapshots.every((s) => s.recentItems.every((item) => !item.rawName.includes(RUN)))).toBe(true);

      // Provider rejection (403) streams FAILED / REJECTED state with AI_PROVIDER_REJECTED over WebSocket.
      rejectNext = true;
      const rejectRes = await http.post('/api/v1/inbox/ai-check')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(200);
      expect(rejectRes.body.queued).toBeGreaterThanOrEqual(1);
      await waitForMessages(connA.ws, connA.messages, () => {
        const snapshots = connA.messages.filter((m) => m.type === 'ai_check_snapshot') as unknown as AiCheckSnapshot[];
        return snapshots.some((s) => s.runId === rejectRes.body.runId && s.status === 'FAILED');
      });
      const rejectedSnap = [...connA.messages]
        .reverse()
        .find((m) => m.type === 'ai_check_snapshot' && m.runId === rejectRes.body.runId) as unknown as AiCheckSnapshot;
      expect(rejectedSnap.counts.rejected).toBeGreaterThanOrEqual(1);
      expect(rejectedSnap.lastError).toEqual({ code: 'AI_PROVIDER_REJECTED' });
    } finally {
      await prisma.inboxItem.updateMany({
        where: { entityId: { in: receipt.items.map((item) => item.id) }, status: 'OPEN' },
        data: { status: 'DISMISSED', resolvedAt: new Date() },
      });
      await prisma.category.deleteMany({ where: { id: category.id } }).catch(() => undefined);
      await http.put('/api/v1/settings')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ aiProvider: 'OFF', updatedAt: updatedSettings.body.updatedAt })
        .expect(200);
    }
  }, 20_000);
});
