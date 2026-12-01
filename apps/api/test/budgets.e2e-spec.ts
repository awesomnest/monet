import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.module.js';
import { bratislavaToday, shiftMonth } from '../src/reporting/reporting.dto.js';
import { configureApp } from '../src/setup.js';

describe('Multi-cadence recurring budgets', () => {
  let app: INestApplication;
  let db: PrismaService;
  let adult: string;
  let otherAdult: string;
  let personId: string;

  const call = (actor: string, method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())[method]('/api/v1' + path).set('Authorization', actor);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const run = randomUUID().slice(0, 8);

    const uA = await db.user.create({
      data: {
        email: `budgets-a-${run}@test.invalid`,
        passwordHash: 'fixture',
        role: 'ADMIN',
        person: { create: { name: 'Budget Owner' } },
      },
      include: { person: true },
    });
    const uB = await db.user.create({
      data: {
        email: `budgets-b-${run}@test.invalid`,
        passwordHash: 'fixture',
        role: 'ADULT',
        person: { create: { name: 'Budget Other' } },
      },
      include: { person: true },
    });
    personId = uA.person!.id;
    adult = 'Bearer ' + (await jwt.signAsync({ sub: uA.id, role: 'ADMIN' }));
    otherAdult = 'Bearer ' + (await jwt.signAsync({ sub: uB.id, role: 'ADULT' }));
  });

  const cleanupCategoryIds: string[] = [];
  const cleanupOverallBudgetIds: string[] = [];

  afterAll(async () => {
    if (db) {
      await db.categoryBudget.updateMany({
        where: {
          deletedAt: null,
          OR: [
            ...(cleanupCategoryIds.length ? [{ categoryId: { in: cleanupCategoryIds } }] : []),
            ...(cleanupOverallBudgetIds.length ? [{ id: { in: cleanupOverallBudgetIds } }] : []),
          ],
        },
        data: { deletedAt: new Date() },
      });
    }
    await app?.close();
  });

  it('supports daily/weekly/monthly/yearly recurring budgets, multiple cadences per category, parent rollup, overall household cap, overrides, forward splits, and overview/averages', async () => {
    const run = randomUUID().slice(0, 8);

    // Private account for adult (to also verify READ scope privacy)
    const acc = (
      await call(adult, 'post', '/accounts')
        .send({
          name: `Budgets Bank ${run}`,
          type: 'BANK',
          currency: 'EUR',
          openingBalance: '10000.00',
          openingDate: '2024-01-01',
          ownerPersonIds: [personId],
          othersAccess: 'NONE',
        })
        .expect(201)
    ).body;

    // 3-level category hierarchy: Food -> Groceries -> Organic, plus unrelated Transport
    const food = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Food ${run}`, nameSk: `Jedlo ${run}` })
        .expect(201)
    ).body;
    const groceries = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Groceries ${run}`, nameSk: `Potraviny ${run}`, parentId: food.id })
        .expect(201)
    ).body;
    const organic = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Organic ${run}`, nameSk: `Bio ${run}`, parentId: groceries.id })
        .expect(201)
    ).body;
    const transport = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Transport ${run}`, nameSk: `Doprava ${run}` })
        .expect(201)
    ).body;
    cleanupCategoryIds.push(food.id, groceries.id, organic.id, transport.id);

    // Expenses in isolated year 2024 so tests are independent of other suites
    // 2024-05-13 is Monday of ISO week 2024-W20 (2024-05-13 .. 2024-05-19)
    const expense = (amount: string, occurredOn: string, categoryId?: string) =>
      call(adult, 'post', '/transactions/expense')
        .send({
          accountId: acc.id,
          currency: 'EUR',
          amount,
          occurredOn,
          ...(categoryId ? { categoryId } : {}),
          description: `Budget tx ${run}`,
        })
        .expect(201);

    await expense('10.00', '2024-05-13', food.id);
    await expense('40.00', '2024-05-13', groceries.id);
    await expense('15.00', '2024-05-15', organic.id);
    await expense('25.00', '2024-05-16', transport.id);
    await expense('30.00', '2024-05-18'); // uncategorized
    // Different week in same month (2024-W21)
    await expense('50.00', '2024-05-22', groceries.id);
    // Different month in same year (2024-06)
    await expense('80.00', '2024-06-10', groceries.id);

    // 1. Multiple cadences concurrently on the same category (Groceries: Weekly + Monthly)
    const groceriesWeekly = (
      await call(adult, 'post', '/budgets')
        .send({
          cadence: 'WEEKLY',
          period: '2024-W20',
          categoryId: groceries.id,
          limitEur: '60.00',
          isRecurring: true,
        })
        .expect(201)
    ).body;

    const groceriesMonthly = (
      await call(adult, 'post', '/budgets')
        .send({
          cadence: 'MONTHLY',
          period: '2024-05',
          categoryId: groceries.id,
          limitEur: '120.00',
          isRecurring: true,
        })
        .expect(201)
    ).body;

    // 2. Parent category budget (Food Monthly) alongside separate child budget (Groceries Monthly)
    const foodMonthly = (
      await call(adult, 'post', '/budgets')
        .send({
          cadence: 'MONTHLY',
          period: '2024-05',
          categoryId: food.id,
          limitEur: '200.00',
          isRecurring: true,
        })
        .expect(201)
    ).body;

    // 3. Daily recurring budget (Food) & Yearly recurring budget (Groceries)
    await call(adult, 'post', '/budgets')
      .send({
        cadence: 'DAILY',
        period: '2024-05-13',
        categoryId: food.id,
        limitEur: '45.00',
        isRecurring: true,
      })
      .expect(201);

    await call(adult, 'post', '/budgets')
      .send({
        cadence: 'YEARLY',
        period: '2024',
        categoryId: groceries.id,
        limitEur: '500.00',
        isRecurring: true,
      })
      .expect(201);

    // 4. Overall household budget (categoryId: null) for Monthly
    const overallMonthly = (
      await call(adult, 'post', '/budgets')
        .send({
          cadence: 'MONTHLY',
          period: '2024-05',
          categoryId: null,
          limitEur: '250.00',
          isRecurring: true,
        })
        .expect(201)
    ).body;

    // Duplicate concurrent creation for the same overall scope/cadence returns [201, 409]
    const [ov1, ov2] = await Promise.all([
      call(adult, 'post', '/budgets').send({
        cadence: 'WEEKLY',
        period: '2024-W20',
        categoryId: null,
        limitEur: '150.00',
        isRecurring: true,
      }),
      call(adult, 'post', '/budgets').send({
        cadence: 'WEEKLY',
        period: '2024-W20',
        categoryId: null,
        limitEur: '150.00',
        isRecurring: true,
      }),
    ]);
    expect([ov1.status, ov2.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const ovWinner = ov1.status === 201 ? ov1.body : ov2.body;
    cleanupOverallBudgetIds.push(overallMonthly.id, ovWinner.id);

    // Verify Daily (2024-05-13): Food rolls up Food (10) + Groceries (40) = 50 -> OVER_BUDGET (> 45)
    const dailyMay13 = (
      await call(adult, 'get', '/budgets?cadence=DAILY&period=2024-05-13').expect(200)
    ).body;
    const foodDailyItem = dailyMay13.items.find((i: { categoryId: string }) => i.categoryId === food.id);
    expect(foodDailyItem).toMatchObject({
      spentEur: '50.00',
      remainingEur: '-5.00',
      status: 'OVER_BUDGET',
      includesChildren: true,
    });

    // Verify Weekly (2024-W20): Groceries rolls up Groceries (40) + Organic (15) = 55 of 60 -> NEAR_LIMIT (91.7%)
    const weeklyW20 = (
      await call(adult, 'get', '/budgets?cadence=WEEKLY&period=2024-W20').expect(200)
    ).body;
    const grocW20 = weeklyW20.items.find((i: { id: string }) => i.id === groceriesWeekly.id);
    expect(grocW20).toMatchObject({
      spentEur: '55.00',
      remainingEur: '5.00',
      status: 'NEAR_LIMIT',
      includesChildren: true,
    });
    // Weekly carries forward into 2024-W21 automatically (50.00 spent on 2024-05-22)
    const weeklyW21 = (
      await call(adult, 'get', '/budgets?cadence=WEEKLY&period=2024-W21').expect(200)
    ).body;
    const grocW21 = weeklyW21.items.find((i: { id: string }) => i.id === groceriesWeekly.id);
    expect(grocW21).toMatchObject({
      spentEur: '50.00',
      remainingEur: '10.00',
      isRecurring: true,
    });

    // Verify Monthly (2024-05):
    // - Food rollup = 10 (food) + 40 + 50 (groceries) + 15 (organic) = 115.00
    // - Groceries rollup = 40 + 50 + 15 = 105.00, marked coveredByParentBudget = true
    // - Overall household = 10 + 40 + 15 + 25 + 30 + 50 = 170.00 of 250.00
    // - Deduplicated summary = Food only (200.00 budgeted, 115.00 spent, 85.00 remaining)
    // - Unbudgeted = Transport (25.00) only (Organic is covered by ancestor Food/Groceries!)
    const monthlyMay = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-05').expect(200)
    ).body;
    expect(monthlyMay.overall).toMatchObject({
      id: overallMonthly.id,
      limitEur: '250.00',
      spentEur: '170.00',
      remainingEur: '80.00',
    });
    const foodMay = monthlyMay.items.find((i: { id: string }) => i.id === foodMonthly.id);
    const grocMay = monthlyMay.items.find((i: { id: string }) => i.id === groceriesMonthly.id);
    expect(foodMay).toMatchObject({
      spentEur: '115.00',
      remainingEur: '85.00',
      includesChildren: true,
      coveredByParentBudget: false,
    });
    expect(grocMay).toMatchObject({
      spentEur: '105.00',
      remainingEur: '15.00',
      coveredByParentBudget: true,
      parentBudgetCategoryName: { nameEn: food.nameEn, nameSk: food.nameSk },
    });
    // Ensure summary counts Food without double-counting Groceries
    expect(monthlyMay.summary.budgetedEur).toBe('200.00');
    expect(monthlyMay.summary.spentEur).toBe('115.00');
    expect(monthlyMay.summary.remainingEur).toBe('85.00');
    expect(monthlyMay.unbudgeted.map((u: { categoryId: string }) => u.categoryId)).toContain(transport.id);
    expect(monthlyMay.unbudgeted.map((u: { categoryId: string }) => u.categoryId)).not.toContain(organic.id);

    // Privacy check: otherAdult cannot read private account spending -> spent is 0.00
    const otherMay = (
      await call(otherAdult, 'get', '/budgets?cadence=MONTHLY&period=2024-05').expect(200)
    ).body;
    expect(otherMay.overall.spentEur).toBe('0.00');

    // Verify Yearly (2024): Groceries = 40 + 15 + 50 + 80 = 185.00
    const yearly2024 = (
      await call(adult, 'get', '/budgets?cadence=YEARLY&period=2024').expect(200)
    ).body;
    expect(yearly2024.items.find((i: { categoryId: string }) => i.categoryId === groceries.id)).toMatchObject({
      spentEur: '185.00',
      remainingEur: '315.00',
    });

    // 5. Single-period override (THIS_PERIOD) on recurring Groceries Monthly for 2024-06
    const overrideJune = (
      await call(adult, 'put', `/budgets/${groceriesMonthly.id}`)
        .send({
          limitEur: '160.00',
          updatedAt: groceriesMonthly.updatedAt,
          scope: 'THIS_PERIOD',
          period: '2024-06',
        })
        .expect(200)
    ).body;
    expect(overrideJune.isRecurring).toBe(false);

    const juneWithOverride = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-06').expect(200)
    ).body;
    expect(juneWithOverride.items.find((i: { categoryId: string }) => i.categoryId === groceries.id)).toMatchObject({
      id: overrideJune.id,
      limitEur: '160.00',
      isOverride: true,
      recurringLimitEur: '120.00',
      spentEur: '80.00',
    });

    // July automatically uses the recurring 120.00 limit
    const julyUnchanged = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-07').expect(200)
    ).body;
    expect(julyUnchanged.items.find((i: { categoryId: string }) => i.categoryId === groceries.id)).toMatchObject({
      id: groceriesMonthly.id,
      limitEur: '120.00',
      isOverride: false,
    });

    // Deleting the June override reverts June back to recurring 120.00
    await call(
      adult,
      'delete',
      `/budgets/${overrideJune.id}?${new URLSearchParams({ updatedAt: overrideJune.updatedAt })}`,
    ).expect(204);
    const juneReverted = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-06').expect(200)
    ).body;
    expect(juneReverted.items.find((i: { categoryId: string }) => i.categoryId === groceries.id)).toMatchObject({
      id: groceriesMonthly.id,
      limitEur: '120.00',
      isOverride: false,
    });

    // 6. Forward edit (FORWARD) splits recurring Food Monthly from 2024-06 onward (250.00), leaving 2024-05 at 200.00
    const splitFood = (
      await call(adult, 'put', `/budgets/${foodMonthly.id}`)
        .send({
          limitEur: '250.00',
          updatedAt: foodMonthly.updatedAt,
          scope: 'FORWARD',
          period: '2024-06',
        })
        .expect(200)
    ).body;
    expect(splitFood.id).not.toBe(foodMonthly.id);

    const mayAfterSplit = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-05').expect(200)
    ).body;
    expect(mayAfterSplit.items.find((i: { categoryId: string }) => i.categoryId === food.id)).toMatchObject({
      id: foodMonthly.id,
      limitEur: '200.00',
      endsOn: '2024-05-01',
    });

    const juneAfterSplit = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-06').expect(200)
    ).body;
    expect(juneAfterSplit.items.find((i: { categoryId: string }) => i.categoryId === food.id)).toMatchObject({
      id: splitFood.id,
      limitEur: '250.00',
    });

    // 7. Forward stop (DELETE ?scope=FORWARD) stops splitFood from 2024-07 onward while keeping 2024-06
    await call(
      adult,
      'delete',
      `/budgets/${splitFood.id}?${new URLSearchParams({
        updatedAt: splitFood.updatedAt,
        scope: 'FORWARD',
        period: '2024-07',
      })}`,
    ).expect(204);

    const juneStillHasFood = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-06').expect(200)
    ).body;
    expect(juneStillHasFood.items.find((i: { categoryId: string }) => i.categoryId === food.id)).toBeDefined();

    const julyStoppedFood = (
      await call(adult, 'get', '/budgets?cadence=MONTHLY&period=2024-07').expect(200)
    ).body;
    expect(julyStoppedFood.items.find((i: { categoryId: string }) => i.categoryId === food.id)).toBeUndefined();

    // 8. Overview and Averages endpoints respond cleanly
    const overview = (await call(adult, 'get', '/budgets/overview').expect(200)).body;
    expect(overview.asOf).toBe(bratislavaToday());
    expect(Object.keys(overview.cadences).sort()).toEqual(['DAILY', 'MONTHLY', 'WEEKLY', 'YEARLY']);

    const averages = (await call(adult, 'get', '/budgets/averages').expect(200)).body;
    expect(averages.monthsUsed).toBe(3);
    expect(typeof averages.overallMonthlyAvgEur).toBe('string');

    // 9. Predictions budgetWatch picks up recurring monthly budgets with parent rollup
    const currentMonth = bratislavaToday().slice(0, 7);
    const prevMonth = shiftMonth(currentMonth, -1);
    const predParent = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Pred Parent ${run}`, nameSk: `Pred Rodic ${run}` })
        .expect(201)
    ).body;
    const predChild = (
      await call(adult, 'post', '/categories')
        .send({ nameEn: `Pred Child ${run}`, nameSk: `Pred Dieta ${run}`, parentId: predParent.id })
        .expect(201)
    ).body;
    cleanupCategoryIds.push(predParent.id, predChild.id);
    // Create recurring budget starting last month -> automatically active in currentMonth!
    await call(adult, 'post', '/budgets')
      .send({
        cadence: 'MONTHLY',
        period: prevMonth,
        categoryId: predParent.id,
        limitEur: '100.00',
        isRecurring: true,
      })
      .expect(201);
    await expense('125.00', `${currentMonth}-01`, predChild.id);

    const pred = (await call(adult, 'get', `/reports/predictions?months=3&accountId=${acc.id}`).expect(200)).body;
    const watch = pred.budgetWatch.find((w: { categoryId: string }) => w.categoryId === predParent.id);
    expect(watch).toMatchObject({
      categoryId: predParent.id,
      limitEur: '100.00',
      actualMtdEur: '125.00',
      status: 'OVER_BUDGET',
    });
  });
});
