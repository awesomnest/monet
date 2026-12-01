import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Decimal } from 'decimal.js';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { EkasaClient } from '../src/receipts/ekasa.client.js';
import { bratislavaToday, comparisonPeriods } from '../src/reporting/reporting.dto.js';
import { configureApp } from '../src/setup.js';

const API = '/api/v1';
const PERIOD = { from: '2025-01-01', to: '2025-01-31' };
const RECEIPT_UID = 'O-50E20000000000000000000000000001';

describe('dashboard and reports (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let authorization: string;
  let child: string;
  let euroId: string;
  let dollarId: string;
  let personId: string;
  let categoryId: string;
  let eventId: string;
  let tagId: string;
  let otherTagId: string;
  let receiptId: string;
  let lineId: string;
  let merchantId: string;

  const api = () => request(app.getHttpServer());
  const get = (path: string) =>
    api()
      .get(API + path)
      .set('Authorization', authorization);
  const post = (path: string) =>
    api()
      .post(API + path)
      .set('Authorization', authorization);
  const put = (path: string) =>
    api()
      .put(API + path)
      .set('Authorization', authorization);
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const user = await prisma.user.create({
      data: {
        email: 'reporting-adult@test.invalid',
        role: 'ADULT',
        passwordHash: 'fixture',
        person: { create: { name: 'Reporting owner' } },
      },
    });
    const jwt = app.get(JwtService);
    authorization = `Bearer ${await jwt.signAsync({ sub: user.id, role: 'ADULT' })}`;
    child = `Bearer ${await jwt.signAsync({ sub: user.id, role: 'CHILD' })}`;

    euroId = (
      await post('/accounts')
        .send({
          name: 'Reporting EUR',
          othersAccess: 'NONE',
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '100.00',
          openingDate: '2025-01-10',
        })
        .expect(201)
    ).body.id;
    dollarId = (
      await post('/accounts')
        .send({
          name: 'Reporting USD',
          type: 'BANK',
          currency: 'USD',
          openingBalance: '20.00',
          openingDate: '2025-01-10',
        })
        .expect(201)
    ).body.id;
    const rateDate = new Date(`${bratislavaToday()}T00:00:00Z`);
    await prisma.exchangeRate.upsert({
      where: { currency_rateDate: { currency: 'USD', rateDate } },
      create: { currency: 'USD', rateDate, rate: '2', source: 'ECB' },
      update: { rate: '2' },
    });
    await prisma.exchangeRate.create({
      data: {
        currency: 'USD',
        rateDate: new Date('9999-12-31'),
        rate: '100',
        source: 'ECB',
      },
    });

    const person = await prisma.person.create({
      data: { name: 'Report beneficiary' },
    });
    personId = person.id;
    categoryId = (
      await prisma.category.create({
        data: { nameEn: 'Groceries, "fresh"', nameSk: 'Potraviny, "čerstvé"' },
      })
    ).id;
    const product = await prisma.product.create({
      data: { name: 'Reporting product', categoryId },
    });
    tagId = (await post('/tags').send({ name: 'Gifts' }).expect(201)).body.id;
    otherTagId = (await post('/tags').send({ name: 'Other line' }).expect(201))
      .body.id;
    eventId = (
      await post('/events')
        .send({ name: 'Weekend', budget: '25,00', tagIds: [tagId] })
        .expect(201)
    ).body.id;

    await post('/transactions/income')
      .send({
        accountId: euroId,
        amount: '50.11',
        currency: 'EUR',
        occurredOn: '2025-01-15',
        beneficiaryId: personId,
      })
      .expect(201);
    await post('/transactions/expense')
      .send({
        accountId: euroId,
        amount: '10.20',
        currency: 'USD',
        accountAmount: '8.20',
        occurredOn: '2025-01-31',
        beneficiaryId: personId,
        categoryId,
        eventId,
      })
      .expect(201);
    await post('/transactions/expense')
      .send({
        accountId: euroId,
        amount: '4',
        currency: 'EUR',
        occurredOn: '2025-01-08',
      })
      .expect(201);
    await post('/transactions/transfer')
      .send({
        accountId: euroId,
        toAccountId: dollarId,
        amount: '10',
        toAmount: '20',
        currency: 'EUR',
        occurredOn: '2025-01-17',
      })
      .expect(201);
    const deleted = await post('/transactions/expense')
      .send({
        accountId: euroId,
        amount: '99',
        currency: 'EUR',
        occurredOn: '2025-01-19',
      })
      .expect(201);
    await api()
      .delete(`${API}/transactions/${deleted.body.id}`)
      .set('Authorization', authorization)
      .expect(204);

    const ekasa = app.get(EkasaClient);
    ekasa.fetchFn = async () =>
      new Response(
        JSON.stringify({
          returnValue: 0,
          receipt: {
            receiptId: RECEIPT_UID,
            type: 'PD',
            ico: '50112000',
            totalPrice: 12,
            issueDate: '14.01.2025 12:30:00',
            organization: { ico: '50112000', name: 'Košice, "Sever"' },
            items: [
              { name: 'Mapped', itemType: 'K', quantity: 1, price: 9.5 },
              { name: 'Unmapped', itemType: 'K', quantity: 1, price: 3 },
              { name: 'Discount', itemType: 'Z', quantity: 1, price: -1 },
            ],
          },
        }),
      );
    const imported = await post('/receipts')
      .send({
        accountId: euroId,
        beneficiaryId: personId,
        qrPayload: RECEIPT_UID,
      })
      .expect(201);
    expect(imported.body.status).toBe('NEEDS_REVIEW');
    expect(imported.body.items).toHaveLength(3);
    receiptId = imported.body.id;
    merchantId = imported.body.merchantId;
    const [line, unassigned, discount] = imported.body.items as {
      id: string;
      beneficiaryId: string;
    }[];
    expect(line!.beneficiaryId).toBe(personId);
    lineId = line!.id;
    // One tag at two levels must never multiply the matching receipt line.
    await put(`/receipt-items/${lineId}`)
      .send({ productId: product.id, eventId, tagIds: [tagId] })
      .expect(200);
    await put(`/receipt-items/${unassigned!.id}`)
      .send({ beneficiaryId: null, tagIds: [otherTagId] })
      .expect(200);
    await put(`/receipt-items/${discount!.id}`)
      .send({ productId: product.id, beneficiaryId: null })
      .expect(200);
    // Jan 31 in Bratislava. The affected spending date stays Jan 14.
    await prisma.receipt.update({
      where: { id: receiptId },
      data: { createdAt: new Date('2025-01-31T22:59:59Z') },
    });
  }, 20_000);

  afterAll(async () => {
    await app?.close();
  });

  it('reconciles every expense breakdown and renders the month from booked EUR amounts', async () => {
    const { body } = await get('/dashboard/summary')
      .query({ ...PERIOD, accountId: euroId })
      .expect(200);
    const ledger = await prisma.transaction.aggregate({
      where: {
        accountId: euroId,
        occurredOn: { gte: new Date(PERIOD.from), lte: new Date(PERIOD.to) },
        deletedAt: null,
        type: 'EXPENSE',
      },
      _sum: { amountEur: true },
    });
    expect(body.summary).toMatchObject({
      incomeEur: '50.11',
      expenseEur: ledger._sum.amountEur!.toFixed(2),
      balanceEur: '119.91',
      missingBalanceCurrencies: [],
      importedReceipts: 1,
      inboxOpen: await prisma.inboxItem.count({ where: { status: 'OPEN' } }),
    });
    expect(body.totals).toEqual({ incomeEur: '50.11', expenseEur: '24.20' });
    for (const key of ['category', 'merchant', 'person', 'event', 'monthly']) {
      const amounts: string[] = body.breakdowns[key].map(
        (row: { expenseEur: string }) => row.expenseEur,
      );
      expect(Decimal.sum(...amounts).toFixed(2)).toBe('24.20');
    }
    expect(body.breakdowns.category).toMatchObject([
      { id: categoryId, expenseEur: '17.70' },
      { id: null, expenseEur: '6.50' },
    ]);
    expect(body.breakdowns.person).toMatchObject([
      { id: personId, expenseEur: '18.20' },
      { id: null, expenseEur: '6.00' },
    ]);
    expect(body.breakdowns.monthly).toEqual([
      { month: '2025-01', incomeEur: '50.11', expenseEur: '24.20' },
    ]);
  });

  it('applies the period, account and beneficiary and values the current balance at the latest rate', async () => {
    const { body } = await get('/dashboard/summary')
      .query({ ...PERIOD, accountId: euroId, personId: 'household' })
      .expect(200);
    expect(body.summary).toMatchObject({
      incomeEur: '0.00',
      expenseEur: '6.00',
      importedReceipts: 0,
    });

    const usd = await get('/dashboard/summary')
      .query({ ...PERIOD, accountId: dollarId })
      .expect(200);
    expect(usd.body.summary).toMatchObject({
      incomeEur: '0.00',
      expenseEur: '0.00',
      balanceEur: '20.00',
    });

    const empty = await get('/dashboard/summary')
      .query({ from: '2025-02-01', to: '2025-02-28', accountId: euroId })
      .expect(200);
    expect(empty.body.summary).toMatchObject({
      expenseEur: '0.00',
      importedReceipts: 0,
    });
  });

  it('intersects all six filters at the spending-line level and exports the matching breakdown', async () => {
    const scope = {
      ...PERIOD,
      accountId: euroId,
      personId,
      categoryId,
      merchantId,
      eventId,
      tagId,
    };
    const { body } = await get('/reports').query(scope).expect(200);
    expect(body.totals.expenseEur).toBe('9.50');
    expect(body.breakdowns.merchant).toMatchObject([
      { id: merchantId, expenseEur: '9.50' },
    ]);
    const options = await get('/reports/filters').expect(200);
    expect(options.body.tags).toContainEqual({ id: tagId, name: 'Gifts' });
    expect(options.body.events).toContainEqual({
      id: eventId,
      name: 'Weekend',
    });

    const csv = await get('/reports/export')
      .query({ ...scope, breakdown: 'category', locale: 'sk' })
      .expect('Content-Type', /text\/csv; charset=utf-8/i)
      .expect('Content-Disposition', /attachment/)
      .expect(200);
    expect(csv.text).toBe(
      '"name","expense_eur"\r\n"Potraviny, ""čerstvé""","9.50"\r\n',
    );

    const noMatch = await get('/reports')
      .query({ ...scope, tagId: otherTagId })
      .expect(200);
    expect(noMatch.body.totals.expenseEur).toBe('0.00');
    expect(noMatch.body.breakdowns.category).toEqual([]);
  });

  it('protects CSV fields that start with spreadsheet formula prefixes', async () => {
    const prefixes = ['=notes', '+notes', '-notes', ' @notes'];
    for (const name of prefixes) {
      const event = await post('/events').send({ name }).expect(201);
      await post('/transactions/expense')
        .send({
          accountId: euroId,
          amount: '1.20',
          currency: 'EUR',
          occurredOn: '2025-02-05',
          eventId: event.body.id,
        })
        .expect(201);
    }
    const csv = await get('/reports/export')
      .query({
        from: '2025-02-05',
        to: '2025-02-05',
        accountId: euroId,
        breakdown: 'event',
      })
      .expect(200);
    for (const prefix of prefixes)
      expect(csv.text).toContain(`"'${prefix.trim()}","1.20"`);
  });

  it('retains line assignments when the same receipt is reprocessed', async () => {
    const retry = await post(`/receipts/${receiptId}/reprocess`).expect(200);
    expect(retry.body.items[0]).toMatchObject({
      id: lineId,
      eventId,
      beneficiaryId: personId,
    });
    expect(
      await prisma.tagAssignment.count({ where: { entityId: lineId, tagId } }),
    ).toBe(1);
  });

  it('excludes deleted tags from report selectors and matches', async () => {
    const scope = { ...PERIOD, accountId: euroId, tagId: otherTagId };
    const active = await get('/reports').query(scope).expect(200);
    expect(active.body.totals.expenseEur).toBe('3.00');

    await api()
      .delete(`${API}/tags/${otherTagId}`)
      .set('Authorization', authorization)
      .expect(204);

    const options = await get('/reports/filters').expect(200);
    expect(options.body.tags).not.toContainEqual(
      expect.objectContaining({ id: otherTagId }),
    );
    const report = await get('/reports').query(scope).expect(200);
    expect(report.body.totals.expenseEur).toBe('0.00');
  });

  it('uses Inbox corrections in breakdowns and CSV while preserving the booked expense', async () => {
    const item = await prisma.inboxItem.findUniqueOrThrow({
      where: {
        type_entityId: { type: 'RECEIPT_TOTAL_MISMATCH', entityId: receiptId },
      },
    });
    await post(`/inbox/${item.id}/resolve`)
      .send({ corrections: [{ itemId: lineId, totalPrice: '10.00' }] })
      .expect(200);

    const scope = { ...PERIOD, accountId: euroId, merchantId };
    const { body } = await get('/reports').query(scope).expect(200);
    expect(body.totals.expenseEur).toBe('12.00');
    expect(body.breakdowns.category).toMatchObject([
      { id: categoryId, expenseEur: '10.00' },
      { id: null, expenseEur: '2.00' },
    ]);

    const csv = await get('/reports/export')
      .query({ ...scope, categoryId, breakdown: 'category' })
      .expect(200);
    expect(csv.text).toContain('"10.00"');
  });

  it('reconciles reviewed product groups, signed adjustments and drill-down CSV', async () => {
    const query = { month: '2025-02', grouping: 'receiptCategory', accountId: euroId, merchantId };
    const { body } = await get('/reports/comparison').query(query).expect(200);
    expect(body.previous).toEqual({ month: '2025-01', from: '2025-01-01', to: '2025-01-31' });
    expect(body.current).toEqual({ month: '2025-02', from: '2025-02-01', to: '2025-02-28' });
    expect(body.totals).toEqual({ previousEur: '12.00', currentEur: '0.00', changeEur: '-12.00' });
    expect(body.rows).toMatchObject([{ id: categoryId, previousEur: '10.00' }, { id: null, previousEur: '2.00' }]);

    const drill = await get('/reports/comparison').query({ ...query, groupId: categoryId }).expect(200);
    expect(drill.body.rows).toMatchObject([{ nameEn: 'Reporting product', previousEur: '10.00' }]);
    const total = await get('/reports/comparison/export').query({ ...query, groupId: categoryId })
      .expect('Content-Type', /text\/csv/).expect(200);
    expect(total.text).toContain('"Reporting product","2025-01-01","2025-01-31","2025-02-01","2025-02-28","10.00","0.00","-10.00"');
    const signed = await get('/reports/comparison').query({ ...query, personId: 'household', groupId: 'uncategorized' }).expect(200);
    expect(signed.body.rows).toMatchObject([{ id: null, previousEur: '2.00' }]);
  });

  it('preserves historical source assignments, rejects invalid assignments and scopes report labels', async () => {
    const { body: source } = await post(`/accounts/${euroId}/income-sources`)
      .send({ label: '=Private salary', kind: 'SALARY' }).expect(201);
    const { body: second } = await post(`/accounts/${euroId}/income-sources`)
      .send({ label: 'Another salary', kind: 'SALARY' }).expect(201);
    const input = { accountId: euroId, incomeSourceId: source.id, amount: '30.24', currency: 'EUR', occurredOn: '2025-04-15', affectsBalance: false };
    const { body: entry } = await post('/transactions/income').send(input).expect(201);
    await post('/transactions/income').send({ ...input, incomeSourceId: second.id, amount: '5.02', occurredOn: '2025-03-30' }).expect(201);
    await post('/transactions/income').send({ ...input, incomeSourceId: null, amount: '0.01' }).expect(201);
    await post('/transactions/income').send({ ...input, accountId: dollarId }).expect(400);
    await post('/transactions/expense').send(input).expect(400);
    const { body: template } = await post('/transactions/templates')
      .send({ name: 'Pay', type: 'INCOME', accountId: euroId, incomeSourceId: source.id }).expect(201);
    expect(template.incomeSourceId).toBe(source.id);
    const path = `/accounts/${euroId}/income-sources/${source.id}`;
    await put(path).send({ updatedAt: source.updatedAt, archived: true }).expect(200);
    await put(path).send({ updatedAt: source.updatedAt, label: 'Stale rename' }).expect(409);
    await post('/transactions/income').send(input).expect(400);

    const query = { month: '2025-04', grouping: 'incomeSource', accountId: euroId, balanceImpact: 'RECORD_ONLY' };
    const { body } = await get('/reports/comparison').query(query).expect(200);
    expect(body.totals).toEqual({ previousEur: '5.02', currentEur: '30.25', changeEur: '25.23' });
    expect(body.rows).toMatchObject([
      { id: source.id, archived: true, nameEn: '=Private salary', currentEur: '30.24' },
      { id: second.id, archived: false, previousEur: '5.02', changeEur: '-5.02' },
      { id: null, currentEur: '0.01' },
    ]);
    const exportResult = await get('/reports/comparison/export').query(query).expect(200);
    expect(exportResult.text).toContain('"\'=Private salary"');
    expect(exportResult.text).toContain('"5.02","0.00","-5.02"');

    const other = await prisma.user.create({ data: { email: 'reporting-outsider@test.invalid', role: 'ADULT', passwordHash: 'fixture' } });
    const otherAuth = `Bearer ${await app.get(JwtService).signAsync({ sub: other.id, role: 'ADULT' })}`;
    await api().get(`${API}/accounts/${euroId}/income-sources`).set('Authorization', otherAuth).expect(404);
    const hidden = await api().get(`${API}/reports/comparison`).query(query).set('Authorization', otherAuth).expect(200);
    expect(hidden.body).toMatchObject({ rows: [], totals: { currentEur: '0.00' } });
    const hiddenCsv = await api().get(`${API}/reports/comparison/export`).query(query).set('Authorization', otherAuth).expect(200);
    expect(hiddenCsv.text).not.toContain('Private salary');

    const edit = { ...input, updatedAt: entry.updatedAt, incomeSourceId: undefined };
    const kept = await put(`/transactions/${entry.id}`).send(edit).expect(200);
    expect(kept.body.incomeSourceId).toBe(source.id);
    const cleared = await put(`/transactions/${entry.id}`)
      .send({ ...edit, updatedAt: kept.body.updatedAt, incomeSourceId: null }).expect(200);
    expect(cleared.body.incomeSourceId).toBeNull();
  });

  it('uses matching day counts in the current Bratislava month', () => {
    expect(comparisonPeriods('2024-03', '2024-03-31')).toEqual({
      previous: { month: '2024-02', from: '2024-02-01', to: '2024-02-29' },
      current: { month: '2024-03', from: '2024-03-01', to: '2024-03-29' },
    });
    expect(comparisonPeriods('2025-01', '2025-01-04').previous.to).toBe('2024-12-04');
  });

  it('defaults to the calendar month and restricts access and invalid queries', async () => {
    const current = await get('/dashboard/summary')
      .query({ accountId: euroId })
      .expect(200);
    expect(current.body.period.from).toBe(
      `${bratislavaToday().slice(0, 7)}-01`,
    );
    await api().get(`${API}/dashboard/summary`).expect(401);
    await api()
      .get(`${API}/reports/export?breakdown=event`)
      .set('Authorization', child)
      .expect(403);
    await get('/reports')
      .query({ from: '2025-02-30', to: '2025-03-01' })
      .expect(400);
    await get('/reports')
      .query({ from: '2025-03-01', to: '2025-02-01' })
      .expect(400);
    await get('/reports/export').query({ breakdown: 'unknown' }).expect(400);
    await post('/tags').send({ name: 'gIfTs' }).expect(409);
  });

  it('tracks one category budget per month against booked report spending and audits changes', async () => {
    const month = '2025-01';
    const newBudget = { month, categoryId, limitEur: '18,00' };
    await api().get(`${API}/budgets`).set('Authorization', child).expect(403);
    await post('/budgets').send({ ...newBudget, month: '2025-13' }).expect(400);
    await post('/budgets').send({ ...newBudget, limitEur: 18 }).expect(400);
    await post('/budgets').send({ ...newBudget, limitEur: '0.00' }).expect(400);

    const [first, second] = await Promise.all([
      post('/budgets').send(newBudget),
      post('/budgets').send(newBudget),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const created = first.status === 201 ? first.body : second.body;
    const endpoint = `/budgets/${created.id}`;

    const report = await get('/reports').query(PERIOD).expect(200);
    const { expenseEur } = report.body.breakdowns.category.find((row: { id: string }) => row.id === categoryId);
    const { body } = await get('/budgets').query({ month }).expect(200);
    expect(body).toMatchObject({
      month,
      items: [{
        id: created.id, categoryId, limitEur: '18.00', spentEur: expenseEur,
        remainingEur: new Decimal('18.00').minus(expenseEur).toFixed(2),
      }],
    });
    const differentMonth = await get('/budgets').query({ month: '2025-02' }).expect(200);
    expect(differentMonth.body.items).toEqual([]);
    const defaultMonth = await get('/budgets').expect(200);
    expect(defaultMonth.body.month).toBe(bratislavaToday().slice(0, 7));

    const updated = await put(endpoint).send({ limitEur: '20.50', updatedAt: created.updatedAt }).expect(200);
    expect(updated.body.limitEur).toBe('20.50');
    await put(endpoint).send({ limitEur: '25.00', updatedAt: created.updatedAt }).expect(409);
    const remove = (updatedAt: string) => api().delete(API + endpoint).set('Authorization', authorization).query({ updatedAt });
    await remove(created.updatedAt).expect(409);
    await remove(updated.body.updatedAt).expect(204);
    const replacement = await post('/budgets').send(newBudget).expect(201);
    expect(replacement.body.id).not.toBe(created.id);

    const audit = await prisma.auditLog.findMany({
      where: { entityId: created.id, entityType: 'category_budget' },
      orderBy: { id: 'asc' },
    });
    expect(audit.map(({ action }) => action)).toEqual([
      'category_budget.create', 'category_budget.update', 'category_budget.delete',
    ]);
  });
});
