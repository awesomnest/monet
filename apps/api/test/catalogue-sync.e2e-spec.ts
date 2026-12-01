import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config/app-config.js';
import type { Env } from '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import type { Document } from '../src/products/catalogue-sync/catalogue-document.js';
import { CatalogueGit } from '../src/products/catalogue-sync/catalogue-git.js';
import { configureApp } from '../src/setup.js';

const path = '/api/v1/catalogue-sync';
const commit = 'a'.repeat(40);
const blob = 'b'.repeat(40);
const sourceUrl = 'https://raw.githubusercontent.com/example/catalogue/main/catalogue.json';

describe('Shared catalogue through product settings APIs', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adult: string;
  let child: string;
  let remote: Document;
  let head: string;
  let sent: Document | null = null;
  let opened = 0;
  let branches = 0;
  let fixture = '';
  const github = 'https://github.com/example/catalogue/pull/42';
  const overrides: Partial<Env> = {
    CATALOGUE_SOURCE_URL: sourceUrl, CATALOGUE_GITHUB_REPO: 'example/catalogue',
    CATALOGUE_GITHUB_BRANCH: 'main', CATALOGUE_GITHUB_PATH: 'catalogue.json', CATALOGUE_GITHUB_TOKEN: 'fixture-catalogue-token',
  };
  const call = (method: 'get' | 'post' | 'put', url: string, actor = adult) =>
    request(app.getHttpServer())[method](url).auth(actor, { type: 'bearer' });
  const post = (url: string) => call('post', path + url);
  const product = (name: string) => call('post', '/api/v1/products').send({ name }).expect(201);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const config = app.get(AppConfig);
    const get = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(<K extends keyof Env>(key: K): Env[K] =>
      Object.hasOwn(overrides, key) ? overrides[key] as Env[K] : get(key),
    );
    app.get(CatalogueGit).fetchFn = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      expect(url.origin).toBe('https://api.github.com');
      expect(init?.redirect).toBe('error');
      const suffix = url.pathname.replace('/repos/example/catalogue/', '');
      if (suffix === 'git/ref/heads/main') return Response.json({ object: { sha: head } });
      if (suffix === 'git/refs' && init?.method === 'POST') { branches++; return Response.json({}); }
      if (suffix === 'contents/catalogue.json' && init?.method === 'PUT') {
        if (typeof init.body !== 'string') throw new Error('Expected a JSON GitHub request');
        const body = JSON.parse(init.body) as { content: string };
        sent = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')) as Document;
        return Response.json({});
      }
      if (suffix === 'contents/catalogue.json') return Response.json({
        sha: blob, encoding: 'base64',
        content: Buffer.from(fixture || JSON.stringify(remote)).toString('base64'),
      });
      if (suffix === 'pulls' && init?.method === 'POST') { opened++; return Response.json({ html_url: github }); }
      if (suffix === 'pulls') return Response.json(opened ? [{ html_url: github }] : []);
      return new Response(null, { status: 404 });
    };
    const [adultUser, childUser] = await Promise.all([
      db.user.create({ data: { email: 'catalogue-adult@test.invalid', role: 'ADULT', passwordHash: 'fixture', person: { create: { name: 'Catalogue user' } } } }),
      db.user.create({ data: { email: 'catalogue-child@test.invalid', role: 'CHILD', passwordHash: 'fixture' } }),
    ]);
    const jwt = app.get(JwtService);
    adult = await jwt.signAsync({ sub: adultUser.id, role: 'ADULT' });
    child = await jwt.signAsync({ sub: childUser.id, role: 'CHILD' });
  });

  afterAll(async () => app?.close());

  it('adopts an explicit match, previews rule precedence, handles dual edits and pulls idempotently', async () => {
    const first = (await product('Catalogue test filter')).body;
    const second = (await product('Catalogue test filter')).body;
    const fallback = (await product('Catalogue fallback filter')).body;
    await call('post', '/api/v1/item-mappings').send({
      normalizedName: 'catalogue test raw', productId: fallback.id, source: 'MANUAL',
    }).expect(201);
    remote = { version: 1, entries: [
      { kind: 'product', key: 'filter', name: 'Catalogue test filter', brand: null, category: null, unit: null },
      { kind: 'product', key: 'special', name: 'Catalogue special filter', brand: null, category: null, unit: 'PIECE' },
      { kind: 'mapping', key: 'global', name: 'catalogue test raw', shop: null, product: 'special', variant: null },
      { kind: 'mapping', key: 'shop', name: ' CATALOGUE TEST RAW ', shop: '51337625', product: 'special', variant: null },
      { kind: 'mapping', key: 'dependent', name: 'filter for shop', shop: '51337625', product: 'filter', variant: null },
    ] };
    head = commit;
    await call('get', path + '/status', child).expect(403);
    const { body: preview } = await post('/pull-preview').expect(200);
    expect(preview.commit).toBe(commit);
    expect(preview.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'filter', reason: 'ADOPTION', candidates: expect.arrayContaining([
        expect.objectContaining({ id: first.id }), expect.objectContaining({ id: second.id }),
      ]) }),
      expect.objectContaining({ key: 'dependent', action: 'SKIP', reason: 'DEPENDENCY' }),
      expect.objectContaining({ key: 'global', action: 'KEEP', reason: 'MANUAL' }),
      expect.objectContaining({ key: 'shop', action: 'ADD', effectiveChange: {
        previous: 'Catalogue fallback filter', next: 'Catalogue special filter',
      } }),
    ]));
    expect(await db.catalogueSyncEntry.count({ where: { sourceKey: 'filter' } })).toBe(0);
    const { body: reviewed } = await post('/resolve-preview').send({
      previewId: preview.previewId, choices: [{ key: 'filter', action: 'ADOPT', entityId: second.id }],
    }).expect(200);
    expect(reviewed.changes).toContainEqual(expect.objectContaining({ key: 'dependent', action: 'ADD' }));
    await post('/apply').send({ previewId: preview.previewId }).expect(200);
    expect((await db.catalogueSyncEntry.findUniqueOrThrow({ where: { sourceKey: 'filter' } })).entityId).toBe(second.id);

    const account = (await call('post', '/api/v1/accounts').send({
      name: 'Catalogue receipts', currency: 'EUR', type: 'BANK', openingDate: '2026-01-01',
    }).expect(201)).body;
    app.get(EkasaClient).fetchFn = async (_input, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON lookup');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      const ico = receiptId.endsWith('0') ? '51337625' : '51337626';
      return Response.json({ returnValue: 0, receipt: {
        receiptId, issueDate: '15.03.2026 14:05:09', totalPrice: 2, type: 'PD',
        items: [{ name: 'Catalogue test raw', itemType: 'K', quantity: 1, price: 2 }],
        organization: { ico, name: `Receipt outlet ${ico}` },
      } });
    };
    const importReceipt = (suffix: number) => call('post', '/api/v1/receipts').send({
      qrPayload: `O-CA7A106000000000000000000000000${suffix}`, accountId: account.id,
    }).expect(201);
    const made = (await db.catalogueSyncEntry.findUniqueOrThrow({ where: { sourceKey: 'special' } })).entityId;
    expect((await importReceipt(0)).body.items[0]).toMatchObject({ productId: made, mappingSource: 'RULE' });
    expect((await importReceipt(1)).body.items[0]).toMatchObject({ productId: fallback.id, mappingSource: 'MANUAL' });
    expect((await db.merchant.findUniqueOrThrow({ where: { ico: '51337625' } })).name).toBe('Receipt outlet 51337625');

    const same = (await post('/pull-preview').expect(200)).body;
    const applied = await post('/apply').send({ previewId: same.previewId }).expect(200);
    expect(applied.body).toMatchObject({ changed: 0, linked: 0 });

    await call('put', `/api/v1/products/${second.id}`).send({ name: 'My filter name', updatedAt: second.updatedAt }).expect(200);
    remote.entries = remote.entries.map((entry) => entry.kind === 'product' && entry.key === 'filter' ?
      { ...entry, name: 'Upstream filter name' } : entry);
    head = 'c'.repeat(40);
    const conflict = (await post('/pull-preview').expect(200)).body;
    expect(conflict.changes).toContainEqual(expect.objectContaining({ key: 'filter', change: 'CONFLICT', action: 'KEEP' }));
    await post('/resolve-preview').send({
      previewId: conflict.previewId, choices: [{ key: 'filter', action: 'USE_THEIRS' }],
    }).expect(200);
    await post('/apply').send({ previewId: conflict.previewId }).expect(200);
    expect((await db.product.findUniqueOrThrow({ where: { id: second.id } })).name).toBe('Upstream filter name');
  }, 20_000);

  it('validates source data and shares only the reviewed document through GitHub', async () => {
    fixture = JSON.stringify({ version: 1, entries: [], accounts: [{ amount: 17 }] });
    await post('/pull-preview').expect(400);
    fixture = '';
    await product('Catalogue only outgoing entry');
    const { body: preview } = await post('/share-preview').send({}).expect(200);
    expect(preview.canOpenPr).toBe(true);
    expect(JSON.stringify(preview.document)).not.toMatch(/openingBalance|payingAccount|passwordHash|fixture-catalogue-token/);
    expect(sent).toBeNull();
    const confirm = () => post('/share-pr').send({ previewId: preview.previewId }).expect(200);
    expect((await confirm()).body.url).toBe(github);
    expect((await confirm()).body.url).toBe(github);
    expect(sent).toEqual(preview.document);
    expect(opened).toBe(1);
    expect(branches).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: preview.previewId, action: 'catalogue_sync.share' } })).toBe(1);
  });
});
