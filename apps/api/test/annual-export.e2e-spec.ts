import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { configureApp } from '../src/setup.js';

describe('Annual financial export pack (#26)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let admin: string;
  let child: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const adminUser = await db.user.create({
      data: { email: `export-admin-${run}@test.invalid`, passwordHash: 'fixture', role: 'ADMIN', person: { create: { name: 'ExportAdmin' } } },
      include: { person: true },
    });
    const childUser = await db.user.create({
      data: { email: `export-child-${run}@test.invalid`, passwordHash: 'fixture', role: 'CHILD', person: { create: { name: 'ExportChild' } } },
    });

    admin = 'Bearer ' + await jwt.signAsync({ sub: adminUser.id, role: 'ADMIN' });
    child = 'Bearer ' + await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });

    const account = await db.account.create({
      data: {
        name: `Export Checking ${run}`,
        type: 'BANK',
        currency: 'EUR',
        openingBalance: '1000.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'NONE',
        owners: { create: { personId: adminUser.person!.id } },
      },
    });
    await db.transaction.create({
      data: {
        type: 'EXPENSE',
        accountId: account.id,
        amount: '42.00',
        currency: 'EUR',
        amountEur: '42.00',
        accountAmount: '42.00',
        occurredOn: new Date('2026-03-10'),
        description: '=SUM(1,2) formula test',
        createdBy: adminUser.id,
      },
    });
  });

  afterAll(async () => app?.close());

  it('rejects CHILD and streams a valid ZIP archive for ADMIN/ADULT', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/reports/annual-export?year=2026&locale=sk')
      .set('Authorization', child)
      .expect(403);

    const res = await request(app.getHttpServer())
      .get('/api/v1/reports/annual-export?year=2026&locale=sk')
      .set('Authorization', admin)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(res.headers['content-type']).toContain('application/zip');
    expect(res.headers['content-disposition']).toContain('monet-annual-pack-2026.zip');
    const buf = res.body as Buffer;
    expect(buf.readUInt32LE(0)).toBe(0x04034b50); // ZIP magic header
    expect(buf.toString('utf8')).toContain('01-transactions.csv');
    expect(buf.toString('utf8')).toContain('04-net-worth-monthly.csv');
    expect(buf.toString('utf8')).toContain('README.txt');
  });
});
