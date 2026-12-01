import { describe, expect, it } from 'vitest';
import type { NotificationKind } from '../../generated/prisma/enums.js';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  isInQuietHours,
  isKindAllowedForUser,
  renderNotificationCopy,
  type NotificationPreferenceFlags,
} from '../notification-copy.js';

const ALL_KINDS: NotificationKind[] = [
  'BUDGET_WARNING',
  'BUDGET_EXCEEDED',
  'PRICE_ALERT',
  'LEAFLET_DEAL',
  'BACKUP_FAILURE',
  'RECEIPT_ATTENTION',
  'SHOPPING_REQUEST',
  'SYSTEM_TEST',
];

describe('isInQuietHours', () => {
  const tz = 'Europe/Bratislava';

  it('returns false when start or end is missing', () => {
    expect(isInQuietHours(null, '10:00')).toBe(false);
    expect(isInQuietHours('08:00', undefined)).toBe(false);
    expect(isInQuietHours(null, null)).toBe(false);
  });

  it('handles same-day windows with inclusive start and exclusive end (winter CET = UTC+1)', () => {
    expect(isInQuietHours('10:00', '12:00', new Date('2024-01-15T08:59:00Z'), tz)).toBe(false); // 09:59 CET
    expect(isInQuietHours('10:00', '12:00', new Date('2024-01-15T09:00:00Z'), tz)).toBe(true); // 10:00 CET
    expect(isInQuietHours('10:00', '12:00', new Date('2024-01-15T10:30:00Z'), tz)).toBe(true); // 11:30 CET
    expect(isInQuietHours('10:00', '12:00', new Date('2024-01-15T11:00:00Z'), tz)).toBe(false); // 12:00 CET
  });

  it('handles DST summer offset (CEST = UTC+2)', () => {
    // 20:00 UTC in July is 22:00 CEST in Bratislava.
    expect(isInQuietHours('22:00', '07:00', new Date('2024-07-15T19:59:00Z'), tz)).toBe(false); // 21:59 CEST
    expect(isInQuietHours('22:00', '07:00', new Date('2024-07-15T20:00:00Z'), tz)).toBe(true); // 22:00 CEST
    expect(isInQuietHours('22:00', '07:00', new Date('2024-07-16T04:59:00Z'), tz)).toBe(true); // 06:59 CEST
    expect(isInQuietHours('22:00', '07:00', new Date('2024-07-16T05:00:00Z'), tz)).toBe(false); // 07:00 CEST
  });

  it('handles overnight wrap around midnight', () => {
    expect(isInQuietHours('22:00', '07:00', new Date('2024-01-15T22:30:00Z'), tz)).toBe(true); // 23:30 CET
    expect(isInQuietHours('22:00', '07:00', new Date('2024-01-15T23:05:00Z'), tz)).toBe(true); // 00:05 CET
    expect(isInQuietHours('22:00', '07:00', new Date('2024-01-16T05:30:00Z'), tz)).toBe(true); // 06:30 CET
    expect(isInQuietHours('22:00', '07:00', new Date('2024-01-16T06:00:00Z'), tz)).toBe(false); // 07:00 CET
    expect(isInQuietHours('22:00', '07:00', new Date('2024-01-15T15:00:00Z'), tz)).toBe(false); // 16:00 CET
  });

  it('ignores invalid formats and zero-length windows', () => {
    expect(isInQuietHours('25:00', '26:00')).toBe(false);
    expect(isInQuietHours('not-a-time', '07:00')).toBe(false);
    expect(isInQuietHours('08:00', '08:00')).toBe(false);
  });
});

describe('isKindAllowedForUser', () => {
  const allOn: NotificationPreferenceFlags = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    enabled: true,
  };

  it('always allows SYSTEM_TEST regardless of role or enabled flag', () => {
    const disabled = { ...allOn, enabled: false };
    expect(isKindAllowedForUser('SYSTEM_TEST', disabled, 'ADMIN')).toBe(true);
    expect(isKindAllowedForUser('SYSTEM_TEST', disabled, 'ADULT')).toBe(true);
    expect(isKindAllowedForUser('SYSTEM_TEST', disabled, 'CHILD')).toBe(true);
  });

  it('blocks every non-test kind when enabled is false', () => {
    const disabled = { ...allOn, enabled: false };
    for (const kind of ALL_KINDS.filter((k) => k !== 'SYSTEM_TEST')) {
      expect(isKindAllowedForUser(kind, disabled, 'ADMIN')).toBe(false);
    }
  });

  it('restricts BACKUP_FAILURE to ADMIN only', () => {
    expect(isKindAllowedForUser('BACKUP_FAILURE', allOn, 'ADMIN')).toBe(true);
    expect(isKindAllowedForUser('BACKUP_FAILURE', allOn, 'ADULT')).toBe(false);
    expect(isKindAllowedForUser('BACKUP_FAILURE', allOn, 'CHILD')).toBe(false);
    expect(isKindAllowedForUser('BACKUP_FAILURE', { ...allOn, backupFailures: false }, 'ADMIN')).toBe(false);
  });

  it('allows money and inbox triggers for ADMIN and ADULT, never CHILD', () => {
    const moneyKinds: NotificationKind[] = [
      'BUDGET_WARNING',
      'BUDGET_EXCEEDED',
      'PRICE_ALERT',
      'LEAFLET_DEAL',
      'RECEIPT_ATTENTION',
    ];
    for (const kind of moneyKinds) {
      expect(isKindAllowedForUser(kind, allOn, 'ADMIN')).toBe(true);
      expect(isKindAllowedForUser(kind, allOn, 'ADULT')).toBe(true);
      expect(isKindAllowedForUser(kind, allOn, 'CHILD')).toBe(false);
    }
  });

  it('allows SHOPPING_REQUEST for all roles when shoppingAtShop is true', () => {
    expect(isKindAllowedForUser('SHOPPING_REQUEST', allOn, 'ADMIN')).toBe(true);
    expect(isKindAllowedForUser('SHOPPING_REQUEST', allOn, 'ADULT')).toBe(true);
    expect(isKindAllowedForUser('SHOPPING_REQUEST', allOn, 'CHILD')).toBe(true);
    expect(isKindAllowedForUser('SHOPPING_REQUEST', { ...allOn, shoppingAtShop: false }, 'CHILD')).toBe(false);
  });
});

describe('renderNotificationCopy', () => {
  const sensitiveParams = {
    budgetName: 'SecretGroceries',
    percent: '93',
    productName: 'OrganicAvocado',
    merchantName: 'SuperMartDeluxe',
    listName: 'WeekendParty',
    itemName: 'ChocolateCake',
    actorName: 'LittleLeo',
    reason: 'DISK_FULL_99',
  };

  it('never leaks sensitive params when privacyMode is true in EN or SK', () => {
    const secrets = Object.values(sensitiveParams);
    for (const locale of ['en', 'sk'] as const) {
      for (const kind of ALL_KINDS) {
        const copy = renderNotificationCopy(kind, locale, true, sensitiveParams);
        expect(copy.title.length).toBeGreaterThan(0);
        expect(copy.body.length).toBeGreaterThan(0);
        for (const secret of secrets) {
          expect(copy.title).not.toContain(secret);
          expect(copy.body).not.toContain(secret);
        }
      }
    }
  });

  it('includes relevant details when privacyMode is false in EN and SK', () => {
    const enBudget = renderNotificationCopy('BUDGET_WARNING', 'en', false, sensitiveParams);
    expect(enBudget.title).toContain('SecretGroceries');
    expect(enBudget.body).toContain('93%');

    const skShopping = renderNotificationCopy('SHOPPING_REQUEST', 'sk', false, sensitiveParams);
    expect(skShopping.title).toContain('WeekendParty');
    expect(skShopping.body).toContain('ChocolateCake');
    expect(skShopping.body).toContain('LittleLeo');

    const enLeaflet = renderNotificationCopy('LEAFLET_DEAL', 'en', false, sensitiveParams);
    expect(enLeaflet.title).toContain('OrganicAvocado');
    expect(enLeaflet.body).toContain('SuperMartDeluxe');
  });
});
