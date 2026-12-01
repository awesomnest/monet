import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { AppConfig } from '../src/config/app-config.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { RedisService } from '../src/redis/redis.module.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';

function extractCookie(setCookies: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  const hit = list.find((c) => c.startsWith(`${name}=`));
  if (!hit) throw new Error(`Missing Set-Cookie header for ${name}`);
  return hit.split(';')[0]!;
}

describe('Users, Auth Security, RBAC Matrix & Token Lifecycle (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let redis: RedisService;
  let jwt: JwtService;
  let config: AppConfig;
  let adminToken: string;
  let adultToken: string;
  let childToken: string;

  const call = (token: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method](API + path).set('Authorization', token);

  async function clearLoopbackRateLimit(email?: string): Promise<void> {
    const keys = ['login:fail:ip:127.0.0.1', 'login:fail:ip:::ffff:127.0.0.1', 'login:fail:ip:::1'];
    if (email) keys.push(`login:fail:acct:${email.toLowerCase()}`);
    await redis.client.del(...keys);
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    redis = app.get(RedisService);
    jwt = app.get(JwtService);
    config = app.get(AppConfig);
    await clearLoopbackRateLimit();
    const run = randomUUID().slice(0, 8);

    const uAdmin = await db.user.create({
      data: { email: `sec-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'Sec Admin' } } },
    });
    const uAdult = await db.user.create({
      data: { email: `sec-adult-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADULT', person: { create: { name: 'Sec Adult' } } },
    });
    const uChild = await db.user.create({
      data: { email: `sec-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'Sec Child' } } },
    });

    adminToken = 'Bearer ' + (await jwt.signAsync({ sub: uAdmin.id, role: 'ADMIN' }));
    adultToken = 'Bearer ' + (await jwt.signAsync({ sub: uAdult.id, role: 'ADULT' }));
    childToken = 'Bearer ' + (await jwt.signAsync({ sub: uChild.id, role: 'CHILD' }));
  });

  afterAll(async () => {
    if (redis) await clearLoopbackRateLimit();
    await app?.close();
  });

  it('enforces the RBAC matrix across ADMIN, ADULT, and CHILD roles', async () => {
    // ADMIN-only endpoints
    await call(adminToken, 'get', '/users').expect(200);
    await call(adultToken, 'get', '/users').expect(403);
    await call(childToken, 'get', '/users').expect(403);

    // ADULT + ADMIN money & catalogue endpoints, blocked for CHILD
    for (const path of ['/accounts', '/persons', '/events', '/tags', '/leaflets/offers', '/reports/net-worth']) {
      await call(adultToken, 'get', path).expect(200);
      await call(childToken, 'get', path).expect(403);
    }

    // CHILD-accessible non-money endpoints (beneficiary names & shopping lists)
    await call(childToken, 'get', '/persons/names').expect(200);
    await call(childToken, 'get', '/shopping-lists').expect(200);
  });

  it('keeps bootstrap credentials inert once at least one user exists', async () => {
    const email = config.get('ADMIN_EMAIL');
    const password = config.get('ADMIN_PASSWORD');
    if (email && password) {
      await request(app.getHttpServer())
        .post(`${API}/auth/login`)
        .send({ email, password })
        .expect(401);
      await clearLoopbackRateLimit(email);
    }
  });

  it('enforces mustChangePassword lock, password rotation, refresh rotation, CSRF origin check, and replay family revocation', async () => {
    const run = randomUUID().slice(0, 8);
    const email = `sec-flow-${run}@test.invalid`;
    const tempPassword = 'TempPassword123!';
    const newPassword = 'RotatedPassword456!';

    // Admin creates an ADULT user with a temporary password (mustChangePassword=true)
    await call(adminToken, 'post', '/users')
      .send({
        email,
        password: tempPassword,
        role: 'ADULT',
        personName: `Flow User ${run}`,
        locale: 'en',
        mustChangePassword: true,
      })
      .expect(201);

    // Login with temporary password
    const firstLogin = await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .send({ email, password: tempPassword })
      .expect(200);
    const firstAccess = `Bearer ${(firstLogin.body as { accessToken: string }).accessToken}`;
    const cookieBeforeChange = extractCookie(firstLogin.headers['set-cookie'], 'monet_refresh');
    expect((firstLogin.body as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(true);

    // Allowed while mustChangePassword=true: /auth/me
    await call(firstAccess, 'get', '/auth/me').expect(200);
    // Blocked while mustChangePassword=true: normal endpoints
    await call(firstAccess, 'get', '/accounts').expect(403);

    // Change password unlocks the user and revokes prior refresh tokens
    await call(firstAccess, 'post', '/auth/password')
      .send({ currentPassword: tempPassword, newPassword })
      .expect(204);

    // Refresh cookie issued before password change must now fail (401)
    await request(app.getHttpServer())
      .post(`${API}/auth/refresh`)
      .set('Cookie', cookieBeforeChange)
      .expect(401);

    // Re-login with new password
    const secondLogin = await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .send({ email, password: newPassword })
      .expect(200);
    const freshAccess = `Bearer ${(secondLogin.body as { accessToken: string }).accessToken}`;
    const cookie1 = extractCookie(secondLogin.headers['set-cookie'], 'monet_refresh');
    expect((secondLogin.body as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(false);

    // Unlocked: can now access normal endpoints
    await call(freshAccess, 'get', '/accounts').expect(200);

    // CSRF defence: mismatched Origin header on /auth/refresh must return 403
    await request(app.getHttpServer())
      .post(`${API}/auth/refresh`)
      .set('Origin', 'https://evil.example.invalid')
      .set('Cookie', cookie1)
      .expect(403);

    // Legitimate rotation: cookie1 -> cookie2
    const rotated = await request(app.getHttpServer())
      .post(`${API}/auth/refresh`)
      .set('Cookie', cookie1)
      .expect(200);
    const cookie2 = extractCookie(rotated.headers['set-cookie'], 'monet_refresh');
    expect(cookie2).not.toBe(cookie1);

    // Replay attack: reusing spent cookie1 must fail (401) AND revoke the entire family (including cookie2!)
    await request(app.getHttpServer())
      .post(`${API}/auth/refresh`)
      .set('Cookie', cookie1)
      .expect(401);

    await request(app.getHttpServer())
      .post(`${API}/auth/refresh`)
      .set('Cookie', cookie2)
      .expect(401);
  });

  it('rate-limits repeated failed login attempts with 429 Too Many Requests', async () => {
    const run = randomUUID().slice(0, 8);
    const email = `sec-ratelimit-${run}@test.invalid`;
    await db.user.create({
      data: {
        email,
        passwordHash: await hashPassword('CorrectPassword123!'),
        role: 'ADULT',
        person: { create: { name: 'Rate Limit User' } },
      },
    });

    try {
      let got429 = false;
      for (let i = 0; i < 10; i++) {
        const res = await request(app.getHttpServer())
          .post(`${API}/auth/login`)
          .send({ email, password: 'WrongPassword123!' });
        if (res.status === 429) {
          got429 = true;
          expect((res.body as { error: string }).error).toBe('RATE_LIMITED');
          break;
        }
        expect(res.status).toBe(401);
      }
      expect(got429).toBe(true);
    } finally {
      await clearLoopbackRateLimit(email);
    }
  });
});
