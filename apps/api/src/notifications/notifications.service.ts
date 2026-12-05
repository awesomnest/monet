import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { BUDGET_CADENCES, currentPeriodFor, parseBudgetPeriod } from '../budgets/budget-periods.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { Prisma } from '../generated/prisma/client.js';
import type { Locale, NotificationKind, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  isInQuietHours,
  isKindAllowedForUser,
  renderNotificationCopy,
  type NotificationCopyParams,
  type NotificationPreferenceFlags,
} from './notification-copy.js';
import { isAllowedPushEndpoint } from './push-endpoint.js';
import type {
  NotificationListQueryDto,
  RegisterPushSubscriptionDto,
  UpdateNotificationPreferencesDto,
} from './notifications.dto.js';
import { VapidKeysService } from './vapid-keys.service.js';
import { WebPushService, type PushPayload } from './web-push.service.js';

const MAX_PUSH_FAILURES = 10;
const NOTIFICATION_RETENTION_DAYS = 90;
const SHOPPING_SESSION_RETENTION_DAYS = 7;

export interface NotifyEventInput {
  kind: NotificationKind;
  url: string;
  dedupeKey?: string;
  params?: NotificationCopyParams;
  /** Roles eligible to receive this event. Defaults to ['ADMIN', 'ADULT']. */
  roles?: Role[];
  /** Explicit allow-list of user IDs (e.g. active shoppers). */
  recipientUserIds?: string[];
  /** Optional user ID to exclude (e.g. the actor who added a shopping item). */
  excludeUserId?: string;
  /** Optional account ID whose READ access must be verified per recipient. */
  accountId?: string | null;
}

function serializePreferences(row: NotificationPreferenceFlags | null): NotificationPreferenceFlags {
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  return {
    enabled: row.enabled,
    privacyMode: row.privacyMode,
    budgetWarning: row.budgetWarning,
    budgetExceeded: row.budgetExceeded,
    priceAlerts: row.priceAlerts,
    leafletDeals: row.leafletDeals,
    backupFailures: row.backupFailures,
    receiptInbox: row.receiptInbox,
    shoppingAtShop: row.shoppingAtShop,
    billReminders: row.billReminders,
    quietHoursStart: row.quietHoursStart,
    quietHoursEnd: row.quietHoursEnd,
  };
}

function endpointHostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'unknown';
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function isoDateOf(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccountAccessService,
    private readonly vapid: VapidKeysService,
    private readonly webPush: WebPushService,
  ) {}

  async getVapidPublicKey(): Promise<{ publicKey: string }> {
    const { publicKey } = await this.vapid.getKeys();
    return { publicKey };
  }

  async getPreferences(userId: string): Promise<NotificationPreferenceFlags> {
    const row = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    return serializePreferences(row);
  }

  async updatePreferences(
    userId: string,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferenceFlags> {
    const current = await this.getPreferences(userId);
    const nextStart = dto.quietHoursStart !== undefined ? dto.quietHoursStart : current.quietHoursStart;
    const nextEnd = dto.quietHoursEnd !== undefined ? dto.quietHoursEnd : current.quietHoursEnd;

    if (Boolean(nextStart) !== Boolean(nextEnd)) {
      throw new BadRequestException({
        error: 'INVALID_QUIET_HOURS',
        message: 'Set both quietHoursStart and quietHoursEnd, or clear both.',
      });
    }

    const next: NotificationPreferenceFlags = {
      enabled: dto.enabled ?? current.enabled,
      privacyMode: dto.privacyMode ?? current.privacyMode,
      budgetWarning: dto.budgetWarning ?? current.budgetWarning,
      budgetExceeded: dto.budgetExceeded ?? current.budgetExceeded,
      priceAlerts: dto.priceAlerts ?? current.priceAlerts,
      leafletDeals: dto.leafletDeals ?? current.leafletDeals,
      backupFailures: dto.backupFailures ?? current.backupFailures,
      receiptInbox: dto.receiptInbox ?? current.receiptInbox,
      shoppingAtShop: dto.shoppingAtShop ?? current.shoppingAtShop,
      billReminders: dto.billReminders ?? current.billReminders,
      quietHoursStart: nextStart ?? null,
      quietHoursEnd: nextEnd ?? null,
    };

    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await tx.notificationPreference.upsert({
        where: { userId },
        create: { userId, ...next },
        update: next,
      });
      await this.audit.record(
        {
          actorId: userId,
          entityType: 'notification_preference',
          entityId: userId,
          action: 'notifications.preferences.update',
          before: current,
          after: next,
        },
        tx,
      );
      return row;
    });

    return serializePreferences(saved);
  }

  async listSubscriptions(userId: string) {
    const rows = await this.prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      deviceLabel: row.deviceLabel,
      endpointHost: endpointHostOf(row.endpoint),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async registerSubscription(userId: string, dto: RegisterPushSubscriptionDto) {
    if (!isAllowedPushEndpoint(dto.endpoint)) {
      throw new BadRequestException({
        error: 'INVALID_PUSH_ENDPOINT',
        message: 'The push endpoint must belong to a known browser push service.',
      });
    }
    const label = dto.deviceLabel?.trim() || null;
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.pushSubscription.upsert({
        where: { endpoint: dto.endpoint },
        create: {
          userId,
          endpoint: dto.endpoint,
          p256dh: dto.keys.p256dh,
          auth: dto.keys.auth,
          deviceLabel: label,
        },
        update: {
          userId,
          p256dh: dto.keys.p256dh,
          auth: dto.keys.auth,
          deviceLabel: label,
          failureCount: 0,
        },
      });
      // Automatically opt the user in when they explicitly register push on a device.
      await tx.notificationPreference.upsert({
        where: { userId },
        create: { userId, ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true },
        update: { enabled: true },
      });
      await this.audit.record(
        {
          actorId: userId,
          entityType: 'push_subscription',
          entityId: saved.id,
          action: 'notifications.subscription.register',
          after: { endpointHost: endpointHostOf(saved.endpoint), deviceLabel: saved.deviceLabel },
        },
        tx,
      );
      return saved;
    });

    return {
      id: row.id,
      deviceLabel: row.deviceLabel,
      endpointHost: endpointHostOf(row.endpoint),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async removeSubscription(userId: string, id: string): Promise<void> {
    const existing = await this.prisma.pushSubscription.findFirst({ where: { id, userId } });
    if (!existing) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      await tx.pushSubscription.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          actorId: userId,
          entityType: 'push_subscription',
          entityId: existing.id,
          action: 'notifications.subscription.remove',
        },
        tx,
      );
    });
  }

  async removeSubscriptionByEndpoint(userId: string, endpoint: string): Promise<{ removed: number }> {
    const res = await this.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    return { removed: res.count };
  }

  async list(userId: string, query: NotificationListQueryDto) {
    const take = query.limit ?? 30;
    const unreadOnly = query.unreadOnly === 'true';
    const [items, unreadCount] = await Promise.all([
      this.prisma.notificationItem.findMany({
        where: { userId, ...(unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.notificationItem.count({ where: { userId, readAt: null } }),
    ]);

    return {
      unreadCount,
      items: items.map((item) => ({
        id: item.id,
        kind: item.kind,
        title: item.title,
        body: item.body,
        url: item.url,
        readAt: item.readAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
      })),
    };
  }

  async unreadCount(userId: string): Promise<{ unread: number }> {
    const unread = await this.prisma.notificationItem.count({ where: { userId, readAt: null } });
    return { unread };
  }

  async markRead(userId: string, id: string): Promise<{ ok: true }> {
    const existing = await this.prisma.notificationItem.findFirst({ where: { id, userId } });
    if (!existing) throw new NotFoundException();
    if (!existing.readAt) {
      await this.prisma.notificationItem.update({ where: { id }, data: { readAt: new Date() } });
    }
    return { ok: true };
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    const res = await this.prisma.notificationItem.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: res.count };
  }

  async sendTest(userId: string): Promise<{
    sent: number;
    failed: number;
    removed: number;
    totalSubscriptions: number;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, locale: true, notificationPreference: true },
    });
    if (!user) throw new NotFoundException();

    const pref = serializePreferences(user.notificationPreference);
    const inApp = renderNotificationCopy('SYSTEM_TEST', user.locale, false);
    const pushCopy = renderNotificationCopy('SYSTEM_TEST', user.locale, pref.privacyMode);
    const targetUrl = user.role === 'CHILD' ? '/notifications' : '/settings/notifications';

    await this.prisma.notificationItem.create({
      data: {
        userId,
        kind: 'SYSTEM_TEST',
        title: inApp.title,
        body: inApp.body,
        url: targetUrl,
      },
    });

    const unread = await this.prisma.notificationItem.count({ where: { userId, readAt: null } });
    return this.deliverPushToUser(userId, {
      title: pushCopy.title,
      body: pushCopy.body,
      url: targetUrl,
      tag: 'monet-system-test',
      badgeCount: unread,
    });
  }

  /**
   * Creates deduplicated in-app notifications and dispatches Web Push for all eligible opted-in recipients.
   * Never throws into domain callers so offline/push failures cannot break ledger, receipt, or backup flows.
   */
  async notify(event: NotifyEventInput): Promise<number> {
    try {
      const roles = event.roles ?? (['ADMIN', 'ADULT'] as Role[]);
      const users = await this.prisma.user.findMany({
        where: {
          isActive: true,
          role: { in: roles },
          ...(event.recipientUserIds || event.excludeUserId
            ? {
                id: {
                  ...(event.recipientUserIds ? { in: event.recipientUserIds } : {}),
                  ...(event.excludeUserId ? { not: event.excludeUserId } : {}),
                },
              }
            : {}),
        },
        select: {
          id: true,
          role: true,
          locale: true,
          notificationPreference: true,
        },
      });
      if (!users.length) return 0;

      const now = new Date();
      let createdCount = 0;

      for (const user of users) {
        const pref = serializePreferences(user.notificationPreference);
        if (!isKindAllowedForUser(event.kind, pref, user.role)) continue;

        if (event.accountId) {
          const scope = await this.access.scope(user.id);
          if (!scope.read.includes(event.accountId)) continue;
        }

        const inAppCopy = renderNotificationCopy(event.kind, user.locale, false, event.params);
        let created = false;
        try {
          await this.prisma.notificationItem.create({
            data: {
              userId: user.id,
              kind: event.kind,
              title: inAppCopy.title,
              body: inAppCopy.body,
              url: event.url,
              dedupeKey: event.dedupeKey ?? null,
            },
          });
          created = true;
          createdCount++;
        } catch (error) {
          if (isUniqueConstraintError(error)) continue;
          throw error;
        }

        if (!created) continue;
        if (isInQuietHours(pref.quietHoursStart, pref.quietHoursEnd, now)) continue;

        const pushCopy = renderNotificationCopy(event.kind, user.locale, pref.privacyMode, event.params);
        const unread = await this.prisma.notificationItem.count({ where: { userId: user.id, readAt: null } });
        const payload: PushPayload = {
          title: pushCopy.title,
          body: pushCopy.body,
          url: event.url,
          tag: event.dedupeKey ? `monet-${event.dedupeKey}` : `monet-${event.kind.toLowerCase()}`,
          badgeCount: unread,
        };
        void this.deliverPushToUser(user.id, payload).catch(() => undefined);
      }

      return createdCount;
    } catch {
      this.logger.warn(`Failed to dispatch ${event.kind} notification.`);
      return 0;
    }
  }

  /**
   * Evaluates active category & overall budgets covering `occurredOn` and triggers deduplicated
   * 80% warning / 100% exceeded notifications for opted-in users with READ access to `accountId`.
   */
  async checkBudgetThresholds(input: {
    categoryId?: string | null;
    occurredOn: Date | string;
    accountId: string;
  }): Promise<void> {
    try {
      const occurredIso = isoDateOf(input.occurredOn);
      const occurredDate = parseCalendarDate(occurredIso);
      if (!occurredDate) return;

      // Resolve the category and up to 2 ancestor levels (MONET supports 3-level category trees).
      const categoryChain = new Set<string>();
      if (input.categoryId) {
        const categories = await this.prisma.category.findMany({
          where: { deletedAt: null },
          select: { id: true, parentId: true },
        });
        const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
        let cursor: string | null | undefined = input.categoryId;
        while (cursor && !categoryChain.has(cursor)) {
          categoryChain.add(cursor);
          cursor = parentOf.get(cursor);
        }
      }

      const periodByCadence = new Map(
        BUDGET_CADENCES.map((cadence) => [
          cadence,
          parseBudgetPeriod(cadence, currentPeriodFor(cadence, occurredIso), occurredIso),
        ]),
      );

      const budgets = await this.prisma.categoryBudget.findMany({
        where: {
          deletedAt: null,
          AND: [
            // `startsOn` and `endsOn` store period start dates (e.g. 2026-03-01 for 2026-03),
            // so each cadence must be checked against its own resolved `period.startsOnDate`.
            {
              OR: BUDGET_CADENCES.map((cadence) => {
                const startDate = periodByCadence.get(cadence)!.startsOnDate;
                return {
                  cadence,
                  startsOn: { lte: startDate },
                  OR: [{ endsOn: null }, { endsOn: { gte: startDate } }],
                };
              }),
            },
            categoryChain.size > 0
              ? { OR: [{ categoryId: null }, { categoryId: { in: [...categoryChain] } }] }
              : { categoryId: null },
          ],
        },
        include: {
          category: { select: { id: true, nameEn: true, nameSk: true } },
        },
      });
      if (!budgets.length) return;

      // Filter opted-in ADMIN/ADULT users who have READ access to the expense's account.
      const users = await this.prisma.user.findMany({
        where: {
          isActive: true,
          role: { in: ['ADMIN', 'ADULT'] },
          notificationPreference: { is: { enabled: true } },
        },
        select: { id: true, role: true, locale: true, notificationPreference: true },
      });
      if (!users.length) return;

      // Preload category descendants map for rollup budgets.
      const allCategories = await this.prisma.category.findMany({
        where: { deletedAt: null },
        select: { id: true, parentId: true },
      });
      const childrenOf = new Map<string, string[]>();
      for (const cat of allCategories) {
        if (cat.parentId) {
          const list = childrenOf.get(cat.parentId) ?? [];
          list.push(cat.id);
          childrenOf.set(cat.parentId, list);
        }
      }
      const subtreeIds = (rootId: string): string[] => {
        const out = new Set<string>([rootId]);
        const queue = [rootId];
        while (queue.length > 0) {
          const current = queue.shift()!;
          for (const childId of childrenOf.get(current) ?? []) {
            if (!out.has(childId)) {
              out.add(childId);
              queue.push(childId);
            }
          }
        }
        return [...out];
      };

      // Deduplicate active budgets per (cadence, categoryId) choosing the most recent startsOn (override wins).
      const effectiveBySlot = new Map<string, (typeof budgets)[number]>();
      for (const budget of budgets) {
        const period = periodByCadence.get(budget.cadence)!;
        if (!budget.isRecurring && isoDateOf(budget.startsOn) !== period.startsOn) continue;
        const slotKey = `${budget.cadence}:${budget.categoryId ?? 'ALL'}`;
        const prev = effectiveBySlot.get(slotKey);
        if (!prev || (!budget.isRecurring && prev.isRecurring) || budget.startsOn > prev.startsOn) {
          effectiveBySlot.set(slotKey, budget);
        }
      }

      for (const user of users) {
        const pref = serializePreferences(user.notificationPreference);
        if (!pref.budgetWarning && !pref.budgetExceeded) continue;

        const scope = await this.access.scope(user.id);
        if (!scope.read.includes(input.accountId)) continue;

        for (const budget of effectiveBySlot.values()) {
          const limit = new Decimal(budget.limitEur.toString());
          if (!limit.gt(0)) continue;

          const period = periodByCadence.get(budget.cadence)!;
          const fromDate = parseCalendarDate(period.from)!;
          const toDate = parseCalendarDate(period.to)!;
          const catFilter = budget.categoryId ? { in: subtreeIds(budget.categoryId) } : undefined;

          const agg = await this.prisma.transaction.aggregate({
            where: {
              deletedAt: null,
              type: 'EXPENSE',
              accountId: { in: scope.read },
              occurredOn: { gte: fromDate, lte: toDate },
              ...(catFilter ? { categoryId: catFilter } : {}),
            },
            _sum: { amountEur: true },
          });

          const spent = new Decimal(agg._sum.amountEur?.toString() ?? '0');
          const pct = spent.div(limit).mul(100);
          if (pct.lt(80)) continue;

          const exceeded = pct.gte(100);
          const kind: NotificationKind = exceeded ? 'BUDGET_EXCEEDED' : 'BUDGET_WARNING';
          if (!isKindAllowedForUser(kind, pref, user.role)) continue;

          const budgetName = budget.category
            ? (user.locale === 'sk' ? budget.category.nameSk : budget.category.nameEn)
            : (user.locale === 'sk' ? 'Celá domácnosť' : 'Whole household');

          await this.notify({
            kind,
            url: '/budgets',
            dedupeKey: `budget:${exceeded ? '100' : '80'}:${budget.id}:${period.startsOn}`,
            recipientUserIds: [user.id],
            roles: [user.role],
            params: {
              budgetName,
              percent: pct.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0),
            },
          });
        }
      }
    } catch {
      this.logger.warn('Budget threshold notification check skipped.');
    }
  }

  /** Daily cleanup of old notifications and expired shopping sessions. */
  async pruneOld(): Promise<void> {
    const notifCutoff = new Date(Date.now() - NOTIFICATION_RETENTION_DAYS * 86_400_000);
    const sessionCutoff = new Date(Date.now() - SHOPPING_SESSION_RETENTION_DAYS * 86_400_000);
    await Promise.all([
      this.prisma.notificationItem.deleteMany({ where: { createdAt: { lt: notifCutoff } } }),
      this.prisma.shoppingSession.deleteMany({
        where: {
          OR: [{ expiresAt: { lt: sessionCutoff } }, { endedAt: { lt: sessionCutoff } }],
        },
      }),
    ]);
  }

  private async deliverPushToUser(
    userId: string,
    payload: PushPayload,
  ): Promise<{ sent: number; failed: number; removed: number; totalSubscriptions: number }> {
    const subscriptions = await this.prisma.pushSubscription.findMany({ where: { userId } });
    let sent = 0;
    let failed = 0;
    let removed = 0;

    for (const sub of subscriptions) {
      const outcome = await this.webPush.send(
        { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload,
      );
      if (outcome === 'sent') {
        sent++;
        await this.prisma.pushSubscription
          .update({ where: { id: sub.id }, data: { lastUsedAt: new Date(), failureCount: 0 } })
          .catch(() => undefined);
      } else if (outcome === 'gone') {
        removed++;
        await this.prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => undefined);
      } else {
        failed++;
        const nextCount = sub.failureCount + 1;
        if (nextCount >= MAX_PUSH_FAILURES) {
          removed++;
          await this.prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => undefined);
        } else {
          await this.prisma.pushSubscription
            .update({ where: { id: sub.id }, data: { failureCount: nextCount } })
            .catch(() => undefined);
        }
      }
    }

    return { sent, failed, removed, totalSubscriptions: subscriptions.length };
  }
}

export type { Locale };
