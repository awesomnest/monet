import type { Locale, NotificationKind, Role } from '../generated/prisma/enums.js';

export interface NotificationPreferenceFlags {
  enabled: boolean;
  privacyMode: boolean;
  budgetWarning: boolean;
  budgetExceeded: boolean;
  priceAlerts: boolean;
  leafletDeals: boolean;
  backupFailures: boolean;
  receiptInbox: boolean;
  shoppingAtShop: boolean;
  billReminders: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferenceFlags = {
  enabled: false,
  privacyMode: true,
  budgetWarning: true,
  budgetExceeded: true,
  priceAlerts: true,
  leafletDeals: true,
  backupFailures: true,
  receiptInbox: true,
  shoppingAtShop: true,
  billReminders: true,
  quietHoursStart: null,
  quietHoursEnd: null,
};

export interface NotificationCopyParams {
  budgetName?: string;
  percent?: string;
  productName?: string;
  merchantName?: string;
  listName?: string;
  itemName?: string;
  actorName?: string;
  reason?: string;
  billName?: string;
  dueOn?: string;
  amount?: string;
}

export interface RenderedCopy {
  title: string;
  body: string;
}

const DEFAULT_TIME_ZONE = 'Europe/Bratislava';

function parseHhMm(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Checks whether `now` falls inside the configured local quiet hours (`HH:mm` in Europe/Bratislava).
 * Supports both same-day windows (e.g. 09:00–17:00) and overnight windows (e.g. 22:00–07:00).
 */
export function isInQuietHours(
  start: string | null | undefined,
  end: string | null | undefined,
  now = new Date(),
  timeZone = DEFAULT_TIME_ZONE,
): boolean {
  if (!start || !end) return false;
  const startMin = parseHhMm(start);
  const endMin = parseHhMm(end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const currentMin = hour * 60 + minute;

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  return currentMin >= startMin || currentMin < endMin;
}

/** Role + preference check for whether a user should receive a given notification kind. */
export function isKindAllowedForUser(
  kind: NotificationKind,
  pref: NotificationPreferenceFlags,
  role: Role,
): boolean {
  if (kind === 'SYSTEM_TEST') return true;
  if (!pref.enabled) return false;

  switch (kind) {
    case 'BACKUP_FAILURE':
      return role === 'ADMIN' && pref.backupFailures;
    case 'BUDGET_WARNING':
      return (role === 'ADMIN' || role === 'ADULT') && pref.budgetWarning;
    case 'BUDGET_EXCEEDED':
      return (role === 'ADMIN' || role === 'ADULT') && pref.budgetExceeded;
    case 'PRICE_ALERT':
      return (role === 'ADMIN' || role === 'ADULT') && pref.priceAlerts;
    case 'LEAFLET_DEAL':
      return (role === 'ADMIN' || role === 'ADULT') && pref.leafletDeals;
    case 'RECEIPT_ATTENTION':
      return (role === 'ADMIN' || role === 'ADULT') && pref.receiptInbox;
    case 'SHOPPING_REQUEST':
      return pref.shoppingAtShop;
    case 'BILL_DUE':
      return (role === 'ADMIN' || role === 'ADULT') && pref.billReminders;
    default:
      return false;
  }
}

/**
 * Renders localized notification title & body.
 * When `privacyMode` is true, returns lock-screen-safe generic wording with no financial/merchant/item details.
 */
export function renderNotificationCopy(
  kind: NotificationKind,
  locale: Locale,
  privacyMode: boolean,
  params: NotificationCopyParams = {},
): RenderedCopy {
  const sk = locale === 'sk';

  if (privacyMode) {
    switch (kind) {
      case 'BUDGET_WARNING':
        return sk
          ? { title: 'MONET · Upozornenie na rozpočet', body: 'Jeden z vašich rozpočtov sa blíži k limitu.' }
          : { title: 'MONET · Budget warning', body: 'One of your budgets is approaching its limit.' };
      case 'BUDGET_EXCEEDED':
        return sk
          ? { title: 'MONET · Prekročený rozpočet', body: 'Jeden z vašich rozpočtov prekročil limit.' }
          : { title: 'MONET · Budget exceeded', body: 'One of your budgets has exceeded its limit.' };
      case 'PRICE_ALERT':
        return sk
          ? { title: 'MONET · Cenové upozornenie', body: 'Bolo spustené nové cenové upozornenie.' }
          : { title: 'MONET · Price alert', body: 'A price alert was triggered on a recent receipt.' };
      case 'LEAFLET_DEAL':
        return sk
          ? { title: 'MONET · Akcia v letáku', body: 'Našla sa nová výhodná ponuka v letákoch.' }
          : { title: 'MONET · Leaflet bargain', body: 'A matching supermarket deal was found.' };
      case 'BACKUP_FAILURE':
        return sk
          ? { title: 'MONET · Chyba zálohy', body: 'Automatická záloha vyžaduje vašu pozornosť.' }
          : { title: 'MONET · Backup alert', body: 'A scheduled backup requires your attention.' };
      case 'RECEIPT_ATTENTION':
        return sk
          ? { title: 'MONET · Doklad vyžaduje kontrolu', body: 'V schránke čaká nová položka na kontrolu.' }
          : { title: 'MONET · Receipt needs attention', body: 'A new item is waiting in your Inbox.' };
      case 'SHOPPING_REQUEST':
        return sk
          ? { title: 'MONET · Nová položka v zozname', body: 'Niekto pridal položku do vášho nákupného zoznamu.' }
          : { title: 'MONET · Shopping list update', body: 'Someone added an item to your active shopping list.' };
      case 'BILL_DUE':
        return sk
          ? { title: 'MONET · Blížiaca sa platba', body: 'Plánovaná pravidelná platba vyžaduje pozornosť.' }
          : { title: 'MONET · Upcoming bill', body: 'A scheduled recurring payment is due soon.' };
      case 'SYSTEM_TEST':
        return sk
          ? { title: 'MONET · Testovacie upozornenie', body: 'Push upozornenia fungujú správne.' }
          : { title: 'MONET · Test notification', body: 'Push notifications are working properly.' };
    }
  }

  switch (kind) {
    case 'BUDGET_WARNING': {
      const name = params.budgetName || (sk ? 'Celá domácnosť' : 'Whole household');
      const pct = params.percent ? `${params.percent}%` : '80%';
      return sk
        ? { title: `Rozpočet ${name} (${pct})`, body: `Výdavky v kategórii ${name} dosiahli ${pct} limitu.` }
        : { title: `${name} budget (${pct})`, body: `Spending for ${name} has reached ${pct} of its limit.` };
    }
    case 'BUDGET_EXCEEDED': {
      const name = params.budgetName || (sk ? 'Celá domácnosť' : 'Whole household');
      const pct = params.percent ? `${params.percent}%` : '100%';
      return sk
        ? { title: `Rozpočet ${name} prekročený`, body: `Výdavky v kategórii ${name} dosiahli ${pct} limitu.` }
        : { title: `${name} budget exceeded`, body: `Spending for ${name} has reached ${pct} of its limit.` };
    }
    case 'PRICE_ALERT': {
      const item = params.productName || (sk ? 'produkt' : 'a product');
      const shop = params.merchantName ? ` (${params.merchantName})` : '';
      return sk
        ? { title: `Cenové upozornenie: ${item}`, body: `Zachytená nezvyčajná cena pre ${item}${shop}.` }
        : { title: `Price alert: ${item}`, body: `Price rule triggered for ${item}${shop}.` };
    }
    case 'LEAFLET_DEAL': {
      const item = params.productName || (sk ? 'sledovaný produkt' : 'a tracked product');
      const shop = params.merchantName ? ` v ${params.merchantName}` : '';
      const shopEn = params.merchantName ? ` at ${params.merchantName}` : '';
      return sk
        ? { title: `Akcia v letáku: ${item}`, body: `Nová akciová ponuka pre ${item}${shop}.` }
        : { title: `Leaflet deal: ${item}`, body: `New promotional deal for ${item}${shopEn}.` };
    }
    case 'BACKUP_FAILURE': {
      const detail = params.reason || 'BACKUP_FAILED';
      return sk
        ? { title: 'Zlyhala záloha MONET', body: `Záloha alebo nahratie do cloudu zlyhalo (${detail}).` }
        : { title: 'MONET backup failed', body: `Backup or cloud upload failed (${detail}).` };
    }
    case 'RECEIPT_ATTENTION': {
      const detail = params.reason || (sk ? 'Skontrolujte doklad v schránke.' : 'Review the receipt in Inbox.');
      return sk
        ? { title: 'Doklad vyžaduje kontrolu', body: detail }
        : { title: 'Receipt needs attention', body: detail };
    }
    case 'SHOPPING_REQUEST': {
      const item = params.itemName || (sk ? 'novú položku' : 'an item');
      const list = params.listName || (sk ? 'nákupného zoznamu' : 'shopping list');
      const who = params.actorName || (sk ? 'Člen domácnosti' : 'A family member');
      return sk
        ? { title: `Pridané do ${list}`, body: `${who} pridal(a): ${item}` }
        : { title: `Added to ${list}`, body: `${who} added: ${item}` };
    }
    case 'BILL_DUE': {
      const bill = params.billName || (sk ? 'Plánovaná platba' : 'Scheduled bill');
      const due = params.dueOn ? ` (${params.dueOn})` : '';
      const amt = params.amount ? ` · ${params.amount}` : '';
      return sk
        ? { title: `Blížiaca sa platba: ${bill}`, body: `Termín${due}${amt}.` }
        : { title: `Upcoming bill: ${bill}`, body: `Due${due}${amt}.` };
    }
    case 'SYSTEM_TEST':
      return sk
        ? { title: 'MONET · Testovacie upozornenie', body: 'Push upozornenia na tomto zariadení sú aktívne.' }
        : { title: 'MONET · Test notification', body: 'Push notifications are active on this device.' };
  }
}
