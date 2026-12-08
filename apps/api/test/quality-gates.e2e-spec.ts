import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/crypto.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { CatalogueGit } from '../src/products/catalogue-sync/catalogue-git.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { LeafletsService } from '../src/leaflets/leaflets.service.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';
const PASSWORD = 'integration-test-password-1';
const runId = randomUUID();
const fixtureUid = () => `O-${randomUUID().replaceAll('-', '').toUpperCase()}`;
const nonFinancialWrites = new Set([
  'POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout', 'POST /auth/password',
  // The food service integration suite checks credential and category approval audits.
  'POST /admin/service-principals/food',
  'POST /admin/service-principals/food/:id/rotate',
  'DELETE /admin/service-principals/food/:id',
  'PUT /admin/service-principals/food/categories/:id',
  'POST /users', 'PUT /users/:id', 'POST /users/:id/password',
  'POST /persons', 'PUT /persons/:id', 'DELETE /persons/:id',
  'PUT /settings', 'POST /settings/ai/test', 'POST /settings/ai/check-inbox', 'POST /inbox/ai-check',
  // Backups copy the ledger, and recovery targets a separate database.
  'POST /backups', 'POST /backups/:id/restore',
  // Draft submissions only stage QR text and filenames. The finalization is audited.
  'POST /receipts/batch/inspect', 'POST /receipts/batch/drafts', 'PUT /receipts/batch/:jobId/positions',
  'POST /catalogue-sync/pull-preview', 'POST /catalogue-sync/file-preview',
  'POST /catalogue-sync/resolve-preview', 'POST /catalogue-sync/share-preview',
  // Statement CSV & AI leaflet previews parse in memory and never write to the ledger.
  'POST /accounts/:id/statement-imports/preview',
  'POST /transaction-rules/test',
  'POST /leaflets/extract-preview',
  // User-scoped notification preferences, push subscriptions, read state, and ephemeral shopping presence.
  'PUT /notifications/preferences',
  'POST /notifications/subscriptions',
  'DELETE /notifications/subscriptions/:id',
  'POST /notifications/subscriptions/unsubscribe',
  'POST /notifications/test',
  'POST /notifications/:id/read',
  'POST /notifications/read-all',
  'POST /shopping-lists/:id/shop-session',
  'DELETE /shopping-lists/:id/shop-session',
  // CHILD-only endpoint; its audit entry is verified in pocket-money.e2e-spec.ts.
  'POST /pocket-money/goals',
]);

function routePaths(target: object): string[] {
  const path = Reflect.getMetadata(PATH_METADATA, target) as string | string[] | undefined;
  return Array.isArray(path) ? path : [path ?? ''];
}

function financialWriteRoutes(app: INestApplication): string[] {
  const scanner = new MetadataScanner();
  const reads = new Set([RequestMethod.GET, RequestMethod.HEAD, RequestMethod.OPTIONS]);
  const routes = new Set<string>();
  for (const module of app.get(ModulesContainer).values()) {
    for (const { metatype } of module.controllers.values()) {
      if (!metatype) continue;
      const prototype = metatype.prototype as Record<string, object>;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[name];
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined || reads.has(method)) continue;
        for (const prefix of routePaths(metatype)) {
          for (const segment of routePaths(handler)) {
            const path = '/' + [prefix, segment].flatMap((part) => part.split('/')).filter(Boolean).join('/');
            const route = `${RequestMethod[method]} ${path}`;
            if (!nonFinancialWrites.has(route)) routes.add(route);
          }
        }
      }
    }
  }
  return [...routes].sort();
}

describe('MVP quality gates', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it.runIf(process.env.MONET_OFFLINE_CHECK === 'true')('runs on a network with no internet route', () => {
    const routes = readFileSync('/proc/net/route', 'utf8');
    expect(routes).not.toMatch(/^\S+\s+00000000\s/m);
    const ipv6 = readFileSync('/proc/net/ipv6_route', 'utf8');
    expect(ipv6).not.toMatch(/^0{32} 00 .* (?!lo\s*$)\S+\s*$/m);
  });

  it('uses the core API with AI off and requires an audit entry for every financial write route', async () => {
    const email = `quality-${runId}@test.invalid`;
    const actor = await prisma.user.create({
      data: { email, passwordHash: await hashPassword(PASSWORD), role: 'ADMIN' },
    });
    const http = request(app.getHttpServer());
    const login = await http.post(`${API}/auth/login`).send({ email, password: PASSWORD }).expect(200);
    const auth = { Authorization: `Bearer ${login.body.accessToken}` };

    const settings = await http.get(`${API}/settings`).set(auth).expect(200);
    if (settings.body.aiProvider !== 'OFF') {
      await http.put(`${API}/settings`).set(auth).send({
        aiProvider: 'OFF', updatedAt: settings.body.updatedAt,
      }).expect(200);
    }
    const offline = await http.get(`${API}/settings`).set(auth).expect(200);
    expect(offline.body.aiProvider).toBe('OFF');

    const observed = new Set<string>();
    async function auditWrite(
      route: string,
      action: string,
      options: {
        id?: string;
        path?: string;
        auditId?: string;
        data?: object;
        image?: { bytes: Buffer; accountId: string; field?: 'file' | 'images' };
        status?: number;
      } = {},
    ) {
      const [method, template] = route.split(' ');
      const path = `${API}${options.path ?? template.replace(':id', options.id ?? '')}`;
      const last = await prisma.auditLog.findFirst({ select: { id: true }, orderBy: { id: 'desc' } });
      const verb = method.toLowerCase() as 'post' | 'put' | 'delete';
      const req = http[verb](path).set(auth);
      if (options.image) {
        req.field('accountId', options.image.accountId).attach(options.image.field ?? 'file', options.image.bytes, 'test-receipt.png');
      } else if (options.data) {
        req.send(options.data);
      }
      const { body } = await req.expect(options.status ?? (method === 'POST' ? 201 : 200));
      const id = options.auditId ?? options.id ?? ((body.id ?? body.jobId) as string);
      expect(id, route).toBeTruthy();
      const record = await prisma.auditLog.findFirst({
        where: { id: { gt: last?.id ?? 0n }, actorId: actor.id, entityId: id, action },
      });
      expect(record, route).not.toBeNull();
      observed.add(route);
      return body as { id: string; updatedAt: string; transactionId: string; items: { id: string }[] };
    }

    const prices = await http.get(`${API}/settings/price-warnings`).set(auth).expect(200);
    const { thresholdPercent, historySize } = prices.body;
    const updated = await auditWrite('PUT /settings/price-warnings', 'setting.update', {
      auditId: 'priceWarnings',
      data: { thresholdPercent: thresholdPercent === 31 ? 32 : 31, historySize, updatedAt: prices.body.updatedAt },
    });
    await http.put(`${API}/settings/price-warnings`).set(auth).send({
      thresholdPercent, historySize, updatedAt: updated.updatedAt,
    }).expect(200);

    await prisma.person.create({ data: { name: 'Quality owner', userId: actor.id } });
    const legacy = await prisma.account.create({
      data: { name: 'Legacy account', type: 'BANK', currency: 'EUR', openingDate: new Date('2026-01-01') },
    });
    const owner = await prisma.person.findUniqueOrThrow({ where: { userId: actor.id } });
    await auditWrite('POST /accounts/:id/recover', 'account.recover', {
      id: legacy.id,
      data: { action: 'ASSIGN_OWNER', updatedAt: legacy.updatedAt.toISOString(), ownerPersonId: owner.id },
    });
    const accountInput = { type: 'BANK', currency: 'EUR', openingBalance: '100', openingDate: '2026-01-01' };
    const account = await auditWrite('POST /accounts', 'account.create', {
      data: { ...accountInput, name: 'Quality account' },
    });
    const other = await auditWrite('POST /accounts', 'account.create', {
      data: { ...accountInput, name: 'Quality savings' },
    });
    const source = await auditWrite('POST /accounts/:id/income-sources', 'income_source.create', {
      path: `/accounts/${account.id}/income-sources`, data: { label: 'Quality source', kind: 'SALARY' },
    });
    await auditWrite('PUT /accounts/:id/income-sources/:sourceId', 'income_source.update', {
      path: `/accounts/${account.id}/income-sources/${source.id}`,
      data: { label: 'Quality source updated', updatedAt: source.updatedAt },
    });
    const card = await auditWrite('POST /accounts/:id/payment-instruments', 'payment_instrument.create', {
      path: `/accounts/${account.id}/payment-instruments`,
      data: { label: 'Quality debit card', kind: 'DEBIT_CARD', holderPersonIds: [owner.id] },
    });
    await auditWrite('PUT /accounts/:id/payment-instruments/:instrumentId', 'payment_instrument.update', {
      path: `/accounts/${account.id}/payment-instruments/${card.id}`,
      data: { label: 'Quality debit card updated', updatedAt: card.updatedAt },
    });
    const comparison = await http.get(`${API}/accounts/${other.id}/balance-preview?date=2026-03-15&bankBalance=120`).set(auth).expect(200);
    await auditWrite('POST /accounts/:id/reconcile', 'account.reconcile', {
      path: `/accounts/${other.id}/reconcile`,
      data: { date: comparison.body.date, bankBalance: comparison.body.bankBalance, expectedBalance: comparison.body.ledgerBalance },
    });
    await auditWrite('POST /accounts/:id/statement-imports/commit', 'statement_import.commit', {
      path: `/accounts/${other.id}/statement-imports/commit`,
      auditId: other.id,
      data: {
        affectsBalance: false,
        rows: [{ occurredOn: '2026-03-16', type: 'EXPENSE', amount: '5.00', description: 'Quality CSV row' }],
      },
    });
    const loan = await auditWrite('POST /accounts', 'account.create', {
      data: { name: 'Quality loan', type: 'LOAN', currency: 'EUR', openingBalance: '-500.00', openingDate: '2026-01-01' },
    });
    await auditWrite('POST /accounts/:id/loan-payments', 'loan_payment.create', {
      path: `/accounts/${loan.id}/loan-payments`,
      auditId: loan.id,
      data: { fromAccountId: other.id, occurredOn: '2026-03-17', principalAmount: '10.00', interestAmount: '2.00' },
    });
    const tag = await auditWrite('POST /tags', 'tag.create', { data: { name: 'Quality tag' } });
    await auditWrite('PUT /tags/:id', 'tag.update', {
      id: tag.id, data: { name: 'Quality tag updated', updatedAt: tag.updatedAt },
    });
    const event = await auditWrite('POST /events', 'event.create', {
      data: {
        name: 'Quality event 2025',
        budget: '100',
        startDate: '2025-12-24',
        recurrence: 'YEARLY',
        dateRule: 'FIXED_DATE',
        leadDays: 30,
        tagIds: [tag.id],
      },
    });
    await auditWrite('PUT /events/:id', 'event.update', {
      id: event.id,
      data: {
        name: 'Quality event updated 2025',
        budget: '90',
        startDate: '2025-12-24',
        recurrence: 'YEARLY',
        dateRule: 'FIXED_DATE',
        leadDays: 45,
        updatedAt: event.updatedAt,
      },
    });
    await auditWrite('POST /events/:id/next-occurrence', 'event.create_occurrence', {
      path: `/events/${event.id}/next-occurrence`,
      data: { asOf: '2026-11-15' },
    });
    await auditWrite('PUT /accounts/:id', 'account.update', {
      id: account.id, data: { name: 'Quality checking', updatedAt: account.updatedAt },
    });
    const transaction = { accountId: account.id, currency: 'EUR', amount: '10', occurredOn: '2026-02-02' };
    const template = await auditWrite('POST /transactions/templates', 'transaction_template.create', {
      data: { name: 'Quality purchase', type: 'EXPENSE', accountId: account.id },
    });
    expect((await http.get(`${API}/transactions/templates`).set(auth).expect(200)).body).toContainEqual(expect.objectContaining({ id: template.id }));
    await auditWrite('DELETE /transactions/templates/:id', 'transaction_template.delete', { id: template.id, status: 204 });
    await auditWrite('POST /transactions/income', 'transaction.create', { data: transaction });
    const expense = await auditWrite('POST /transactions/expense', 'transaction.create', { data: { ...transaction, eventId: event.id } });
    await auditWrite('PUT /tags/assignments/:entityType/:entityId', 'tag_assignment.update', {
      path: `/tags/assignments/TRANSACTION/${expense.id}`, auditId: expense.id,
      data: { tagIds: [tag.id], updatedAt: expense.updatedAt },
    });
    const taggedExpense = await http.get(`${API}/transactions/${expense.id}`).set(auth).expect(200);
    await auditWrite('POST /transactions/transfer', 'transaction.create', {
      data: { ...transaction, toAccountId: other.id },
    });
    await auditWrite('PUT /transactions/:id', 'transaction.update', {
      id: expense.id, data: { ...transaction, amount: '15', updatedAt: taggedExpense.body.updatedAt },
    });
    await auditWrite('DELETE /transactions/:id', 'transaction.delete', { id: expense.id, status: 204 });
    const balance = await http.get(`${API}/accounts/${account.id}`).set(auth).expect(200);
    expect(balance.body.balance).toBe('100.00');
    await http.get(`${API}/dashboard/summary`).query({ accountId: account.id }).set(auth).expect(200);
    await http.get(`${API}/reports/export`).query({ accountId: account.id, breakdown: 'monthly' }).set(auth).expect(200);

    const category = await auditWrite('POST /categories', 'category.create', {
      data: { nameEn: 'Quality category', nameSk: 'Testovacia kategória' },
    });
    await auditWrite('PUT /categories/:id', 'category.update', {
      id: category.id, data: { nameEn: 'Quality category updated', updatedAt: category.updatedAt },
    });
    const budget = await auditWrite('POST /budgets', 'category_budget.create', {
      data: { month: '2026-01', categoryId: category.id, limitEur: '80.00' },
    });
    const changedBudget = await auditWrite('PUT /budgets/:id', 'category_budget.update', {
      id: budget.id, data: { limitEur: '95.00', updatedAt: budget.updatedAt },
    });
    await auditWrite('DELETE /budgets/:id', 'category_budget.delete', {
      id: budget.id, path: `/budgets/${budget.id}?${new URLSearchParams({ updatedAt: changedBudget.updatedAt })}`, status: 204,
    });
    await auditWrite('DELETE /categories/:id', 'category.delete', { id: category.id, status: 204 });
    const mergeSourceCategory = await auditWrite('POST /categories', 'category.create', {
      data: { nameEn: 'Quality merge source', nameSk: 'Test zlúčenia zdroj' },
    });
    const mergeTargetCategory = await auditWrite('POST /categories', 'category.create', {
      data: { nameEn: 'Quality merge target', nameSk: 'Test zlúčenia cieľ' },
    });
    await auditWrite('POST /categories/:id/merge', 'category.merge', {
      path: `/categories/${mergeSourceCategory.id}/merge`,
      auditId: mergeTargetCategory.id,
      status: 200,
      data: { targetCategoryId: mergeTargetCategory.id },
    });
    await auditWrite('DELETE /categories/:id', 'category.delete', { id: mergeTargetCategory.id, status: 204 });

    const catalogue = app.get(CatalogueGit);
    vi.spyOn(catalogue, 'status').mockReturnValue({ runtime: true, canOpenPr: true });
    vi.spyOn(catalogue, 'pull').mockResolvedValue({
      document: { version: 1, entries: [] }, commit: 'a'.repeat(40),
      git: { repository: 'example/catalogue', branch: 'main', path: 'catalogue.json', blob: 'b'.repeat(40) },
    });
    vi.spyOn(catalogue, 'openPr').mockResolvedValue('https://github.com/example/catalogue/pull/1');
    const importedCatalogue = await http.post(`${API}/catalogue-sync/file-preview`).set(auth).attach(
      'file', Buffer.from(JSON.stringify({ version: 1, entries: [
        { kind: 'brand', key: `quality:${runId}`, name: `Catalogue brand ${runId}` },
      ] })), 'catalogue.json',
    ).expect(200);
    await auditWrite('POST /catalogue-sync/apply', 'catalogue_sync.pull', {
      status: 200, data: { previewId: importedCatalogue.body.previewId },
    });
    const exportedCatalogue = await http.post(`${API}/catalogue-sync/share-preview`).set(auth).send({}).expect(200);
    await auditWrite('POST /catalogue-sync/share-pr', 'catalogue_sync.share', {
      status: 200, data: { previewId: exportedCatalogue.body.previewId },
    });
    const brand = await auditWrite('POST /brands', 'brand.create', { data: { name: 'Quality brand' } });
    await auditWrite('PUT /brands/:id', 'brand.update', {
      id: brand.id, data: { name: 'Quality brand updated', updatedAt: brand.updatedAt },
    });
    const product = await auditWrite('POST /products', 'product.create', {
      data: { name: 'Quality product', brandId: brand.id },
    });
    const target = await auditWrite('POST /products', 'product.create', { data: { name: 'Quality target' } });
    await auditWrite('PUT /products/:id', 'product.update', {
      id: product.id, data: { name: 'Quality product updated', updatedAt: product.updatedAt },
    });
    const variant = await auditWrite('POST /product-variants', 'product_variant.create', {
      data: { productId: product.id, name: '500 ml', sizeAmount: '0.5', sizeUnit: 'L' },
    });
    await auditWrite('PUT /product-variants/:id', 'product_variant.update', {
      id: variant.id, data: { name: 'Small bottle', updatedAt: variant.updatedAt },
    });
    const mapping = await auditWrite('POST /item-mappings', 'item_mapping.create', {
      data: { productId: product.id, normalizedName: 'Quality item', source: 'MANUAL' },
    });
    await auditWrite('PUT /item-mappings/:id', 'item_mapping.update', {
      id: mapping.id, data: { productVariantId: variant.id, updatedAt: mapping.updatedAt },
    });
    await auditWrite('DELETE /item-mappings/:id', 'item_mapping.delete', { id: mapping.id, status: 200 });
    const alertRule = await auditWrite('POST /price-alerts/rules', 'price_alert_rule.create', {
      data: { kind: 'MAX_PRICE', productId: product.id, unit: 'L', targetUnitPrice: '9.99' },
    });
    const updatedAlertRule = await auditWrite('PUT /price-alerts/rules/:id', 'price_alert_rule.update', {
      id: alertRule.id, path: `/price-alerts/rules/${alertRule.id}`,
      data: { targetUnitPrice: '10.50', updatedAt: alertRule.updatedAt },
    });
    await auditWrite('DELETE /price-alerts/rules/:id', 'price_alert_rule.delete', {
      id: alertRule.id,
      path: `/price-alerts/rules/${alertRule.id}?${new URLSearchParams({ updatedAt: updatedAlertRule.updatedAt })}`,
      status: 204,
    });

    // eKasa is optional and outside the offline boundary. Fixtures keep receipt mutations testable.
    app.get(EkasaClient).fetchFn = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON lookup body');
      const { receiptId } = JSON.parse(init.body) as { receiptId: string };
      return Response.json({ returnValue: 0, receipt: {
        receiptId, ico: '99872751', issueDate: '15.03.2026 14:05:09', totalPrice: 2, type: 'PD',
        items: [
          { name: 'Quality item', itemType: 'K', quantity: 1, price: 2.5 },
          { name: 'Clubcard zľava', itemType: 'Z', quantity: 1, price: -0.5 },
        ],
        organization: { ico: '99872751', name: 'Quality shop' },
      } });
    };
    const receipt = await auditWrite('POST /receipts', 'receipt.import', {
      data: { accountId: account.id, qrPayload: fixtureUid() },
    });
    expect(await prisma.auditLog.findFirst({
      where: { entityId: receipt.transactionId, actorId: actor.id, action: 'transaction.create' },
    })).not.toBeNull();
    await auditWrite('POST /receipts/:id/reprocess', 'receipt.import', { id: receipt.id, status: 200 });
    const detail = await http.get(`${API}/receipts/${receipt.id}`).set(auth).expect(200);
    const itemId = detail.body.items[0].id as string;
    const discountItemId = detail.body.items[1].id as string;
    await auditWrite('PUT /receipt-items/:id', 'receipt_item.update', {
      id: itemId, data: { productId: product.id, productVariantId: variant.id, eventId: event.id, tagIds: [tag.id] },
    });
    const classification = await http.get(`${API}/receipt-items/${itemId}/classification`).set(auth).expect(200);
    await auditWrite('POST /receipt-items/:id/classification', 'receipt_item.update', {
      id: itemId, path: `/receipt-items/${itemId}/classification`,
      data: { scope: 'SHOP', revision: classification.body.revision, productId: product.id },
    });
    await auditWrite('PUT /receipts/:id/discounts/:discountItemId/allocations', 'receipt_discount.allocate', {
      path: `/receipts/${receipt.id}/discounts/${discountItemId}/allocations`,
      auditId: discountItemId,
      data: { allocations: [{ targetItemId: itemId, amount: '0.50' }] },
      status: 200,
    });
    await auditWrite('POST /receipts/:id/discounts/:discountItemId/allocate-proportional', 'receipt_discount.allocate', {
      path: `/receipts/${receipt.id}/discounts/${discountItemId}/allocate-proportional`,
      auditId: discountItemId,
      data: { targetItemIds: [itemId] },
      status: 200,
    });
    await auditWrite('DELETE /receipts/:id/discounts/:discountItemId/allocations', 'receipt_discount.clear', {
      path: `/receipts/${receipt.id}/discounts/${discountItemId}/allocations`,
      auditId: discountItemId,
      status: 200,
    });
    const payment = await http.get(`${API}/receipts/${receipt.id}`).set(auth).expect(200);
    await auditWrite('PUT /receipts/:id/payment', 'receipt.correct_payment', {
      id: receipt.id, path: `/receipts/${receipt.id}/payment`,
      data: { accountId: other.id, beneficiaryId: null, updatedAt: payment.body.updatedAt },
    });
    const shoppingList = await auditWrite('POST /shopping-lists', 'shopping_list.create', {
      data: { name: 'Quality list', eventId: event.id },
    });
    await auditWrite('PUT /shopping-lists/:id', 'shopping_list.update', {
      id: shoppingList.id, data: { name: 'Quality list updated', isTemplate: true },
    });
    const clonedList = await auditWrite('POST /shopping-lists/:id/clone', 'shopping_list.clone', {
      path: `/shopping-lists/${shoppingList.id}/clone`,
      data: { name: 'Quality list copy' },
    });
    await auditWrite('POST /shopping-lists/:id/seed-from-event', 'shopping_list.seed_from_event', {
      path: `/shopping-lists/${shoppingList.id}/seed-from-event`,
      auditId: shoppingList.id,
      status: 201,
    });
    const listItem = await auditWrite('POST /shopping-lists/:id/items', 'shopping_list_item.create', {
      path: `/shopping-lists/${shoppingList.id}/items`,
      data: { productId: product.id, quantity: '2' },
    });
    await auditWrite('PUT /shopping-lists/:id/items/:itemId', 'shopping_list_item.update', {
      path: `/shopping-lists/${shoppingList.id}/items/${listItem.id}`,
      auditId: listItem.id,
      data: { status: 'CHECKED' },
    });
    await auditWrite('DELETE /shopping-lists/:id/items/:itemId', 'shopping_list_item.delete', {
      path: `/shopping-lists/${shoppingList.id}/items/${listItem.id}`,
      auditId: listItem.id,
      status: 204,
    });
    await auditWrite('DELETE /shopping-lists/:id', 'shopping_list.delete', { id: clonedList.id, status: 204 });
    const offer = await auditWrite('POST /leaflets/offers', 'promotional_offer.create', {
      data: {
        merchantName: 'Quality Leaflet Shop',
        productId: product.id,
        rawTitle: 'Quality Butter 250g',
        promoPrice: '1.99',
        validFrom: '2026-04-10',
        validTo: '2026-04-16',
      },
    });
    await auditWrite('PUT /leaflets/offers/:id', 'promotional_offer.update', {
      id: offer.id,
      path: `/leaflets/offers/${offer.id}`,
      data: { promoPrice: '1.89' },
    });
    await auditWrite('POST /leaflets/offers/batch', 'promotional_offer.batch_create', {
      path: '/leaflets/offers/batch',
      data: {
        offers: [
          {
            merchantName: 'Quality Leaflet Shop',
            rawTitle: 'Quality Batch Item',
            promoPrice: '2.49',
            validFrom: '2026-04-10',
            validTo: '2026-04-16',
          },
        ],
      },
      status: 201,
    });
    const leafletsSvc = app.get(LeafletsService);
    const origLeafletFetch = leafletsSvc.fetchFn;
    leafletsSvc.fetchFn = async () => Response.json({ offers: [] });
    try {
      await auditWrite('POST /leaflets/sync', 'promotional_offer.sync', {
        path: '/leaflets/sync',
        auditId: actor.id,
        data: { feedUrl: 'https://feed.example.invalid/empty.json' },
      });
    } finally {
      leafletsSvc.fetchFn = origLeafletFetch;
    }
    await auditWrite('DELETE /leaflets/offers/:id', 'promotional_offer.delete', {
      id: offer.id,
      path: `/leaflets/offers/${offer.id}`,
      status: 204,
    });
    await auditWrite('DELETE /events/:id', 'event.delete', { id: event.id, status: 204 });
    await auditWrite('DELETE /tags/:id', 'tag.delete', { id: tag.id, status: 204 });
    const image = await QRCode.toBuffer(fixtureUid(), { scale: 8 });
    await auditWrite('POST /receipts/image', 'receipt.import', { image: { bytes: image, accountId: account.id } });
    await auditWrite('POST /receipts/batch/start', 'receipt_batch.create', {
      data: { accountId: account.id }, status: 202,
    });
    await auditWrite('POST /receipts/batch', 'receipt_batch.create', {
      image: { bytes: image, accountId: account.id, field: 'images' }, status: 202,
    });
    const preview = await http.get(`${API}/products/${product.id}/merge-preview`).set(auth).expect(200);
    const draft = await http.post(`${API}/receipts/batch/drafts`).set(auth).send({
      submissionKey: randomUUID(), expectedCount: 1, affectsBalance: false,
    }).expect(201);
    const draftId = draft.body.jobId as string;
    await http.put(`${API}/receipts/batch/${draftId}/positions`).set(auth).send({
      positions: [{ position: 1, fileName: 'unreadable.png' }],
    }).expect(200);
    await auditWrite('POST /receipts/batch/:jobId/finalize', 'receipt_batch.submit', {
      path: `/receipts/batch/${draftId}/finalize`, auditId: draftId, status: 202,
    });
    await auditWrite('PUT /receipts/batch/:jobId/balance-impact', 'receipt_batch.balance_impact', {
      path: `/receipts/batch/${draftId}/balance-impact`, auditId: draftId, data: { affectsBalance: true },
    });
    await auditWrite('POST /products/:id/merge', 'product.merge', {
      id: product.id,
      auditId: target.id,
      data: { targetProductId: target.id, expectedReceiptItemCount: preview.body.receiptItemCount },
    });

    await http.get(`${API}/inbox`).set(auth).expect(200);
    const toAcknowledge = await prisma.inboxItem.create({
      data: { type: 'PRICE_WARNING', entityType: 'RECEIPT', entityId: receipt.id },
    });
    const toDismiss = await prisma.inboxItem.create({
      data: { type: 'PRICE_WARNING', entityType: 'RECEIPT', entityId: randomUUID() },
    });
    const toBulkResolve = await prisma.inboxItem.create({
      data: { type: 'POSSIBLE_DUPLICATE', entityType: 'RECEIPT', entityId: receipt.id },
    });
    const toBulkDismiss = await prisma.inboxItem.create({
      data: { type: 'PRICE_WARNING', entityType: 'RECEIPT', entityId: randomUUID() },
    });
    await auditWrite('POST /inbox/:id/resolve', 'inbox_item.resolve', {
      id: toAcknowledge.id, data: {}, status: 200,
    });
    await auditWrite('POST /inbox/:id/dismiss', 'inbox_item.dismiss', { id: toDismiss.id, status: 200 });
    await auditWrite('POST /inbox/bulk-resolve', 'inbox_item.resolve', {
      data: { ids: [toBulkResolve.id] }, auditId: toBulkResolve.id,
    });
    await auditWrite('POST /inbox/bulk-dismiss', 'inbox_item.dismiss', {
      data: { ids: [toBulkDismiss.id] }, auditId: toBulkDismiss.id,
    });

    const txRule = await auditWrite('POST /transaction-rules', 'transaction_rule.create', {
      data: {
        name: 'Quality Gate Rule',
        field: 'DESCRIPTION',
        matchMode: 'CONTAINS',
        pattern: 'LIDL',
        cleanDescription: 'Lidl',
      },
      status: 201,
    });
    await auditWrite('PUT /transaction-rules/:id', 'transaction_rule.update', {
      id: txRule.id,
      data: { priority: 25 },
      status: 200,
    });
    await auditWrite('DELETE /transaction-rules/:id', 'transaction_rule.delete', {
      id: txRule.id,
      status: 200,
    });

    const recRule = await auditWrite('POST /recurring-rules', 'recurring_rule.create', {
      data: {
        name: 'Quality Gate Recurring',
        frequency: 'MONTHLY',
        nextRunOn: '2026-06-01',
        bookingMode: 'APPROVE_IN_INBOX',
        type: 'EXPENSE',
        accountId: account.id,
        amount: '19.99',
      },
      status: 201,
    });
    await auditWrite('PUT /recurring-rules/:id', 'recurring_rule.update', {
      id: recRule.id,
      data: { amount: '21.00' },
      status: 200,
    });
    await auditWrite('POST /recurring-rules/:id/run-now', 'recurring_occurrence.book', {
      path: `/recurring-rules/${recRule.id}/run-now`,
      status: 200,
    });
    const pendingApprove = await prisma.recurringOccurrence.create({
      data: { ruleId: recRule.id, dueOn: new Date('2026-07-01'), status: 'PENDING', amount: '21.00' },
    });
    await auditWrite('POST /recurring-rules/occurrences/:id/approve', 'recurring_occurrence.approve', {
      id: pendingApprove.id,
      path: `/recurring-rules/occurrences/${pendingApprove.id}/approve`,
      data: {},
      status: 200,
    });
    const pendingSkip = await prisma.recurringOccurrence.create({
      data: { ruleId: recRule.id, dueOn: new Date('2026-08-01'), status: 'PENDING', amount: '21.00' },
    });
    await auditWrite('POST /recurring-rules/occurrences/:id/skip', 'recurring_occurrence.skip', {
      id: pendingSkip.id,
      path: `/recurring-rules/occurrences/${pendingSkip.id}/skip`,
      status: 200,
    });
    await auditWrite('DELETE /recurring-rules/:id', 'recurring_rule.delete', {
      id: recRule.id,
      status: 200,
    });

    const goal = await auditWrite('POST /savings-goals', 'savings_goal.create', {
      data: {
        accountId: account.id,
        name: 'Quality Gate Goal',
        targetAmount: '1000.00',
        allocatedAmount: '100.00',
      },
      status: 201,
    });
    await auditWrite('PUT /savings-goals/:id', 'savings_goal.update', {
      id: goal.id,
      data: { targetAmount: '1200.00' },
      status: 200,
    });
    await auditWrite('POST /savings-goals/:id/allocate', 'savings_goal.allocate', {
      id: goal.id,
      path: `/savings-goals/${goal.id}/allocate`,
      data: { delta: '50.00' },
      status: 200,
    });
    await auditWrite('DELETE /savings-goals/:id', 'savings_goal.archive', {
      id: goal.id,
      status: 200,
    });

    const warrantyItem = await prisma.receiptItem.findFirst({ where: { receiptId: receipt.id }, select: { id: true } });
    await auditWrite('PUT /receipt-items/:id/warranty', 'receipt_item.warranty.update', {
      id: warrantyItem!.id,
      path: `/receipt-items/${warrantyItem!.id}/warranty`,
      data: { warrantyMonths: 24, warrantyNote: 'Quality Gate Warranty' },
      status: 200,
    });

    const cashAccount = await prisma.account.create({
      data: {
        name: `QG Cash ${runId.slice(0, 6)}`,
        type: 'CASH',
        currency: 'EUR',
        openingBalance: '0.00',
        openingDate: new Date('2026-01-01'),
        othersAccess: 'WRITE',
      },
    });
    await auditWrite('PUT /pocket-money/accounts/:id', 'account.pocket_money.update', {
      id: cashAccount.id,
      path: `/pocket-money/accounts/${cashAccount.id}`,
      data: { isPocketMoney: true },
      status: 200,
    });

    expect([...observed].sort(), 'Every financial write route needs a successful mutation and audit assertion')
      .toEqual(financialWriteRoutes(app));
  }, 20_000);
});
