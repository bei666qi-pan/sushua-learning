import type {DatabaseSync} from 'node:sqlite';
import {isLocale, type Locale} from '@/i18n/locale';
import {findDiscoveryBank, listDiscoveryBanks} from './catalog';
import {discoveryCopy, guideIds} from './content';
import {discoveryBanksInLocale, discoveryPageCount, discoveryPageNumber} from './pagination';

type RouteCheck = {status: 'ok'; locale: Locale} | {status: 'not-found'; locale: Locale; bank: boolean} | {status: 'unavailable'};

/** Check before a streaming response can turn a missing public page into HTTP 200. */
export function checkDiscoveryRequest(pathname: string, search: URLSearchParams, database: () => DatabaseSync): RouteCheck {
  const path = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const parts = path.split('/').slice(2), candidate = parts[0];
  const locale = isLocale(candidate) ? candidate : 'zh-CN';
  const missing = (bank = false): RouteCheck => ({status: 'not-found', locale, bank});
  if (!isLocale(candidate)) return missing();
  if (parts.length === 1) return {status: 'ok', locale};
  if (parts.length === 3 && parts[1] === 'guides') {
    return (guideIds as readonly string[]).includes(parts[2]) ? {status: 'ok', locale} : missing();
  }
  if (parts[1] !== 'banks' || parts.length > 3) return missing();
  try {
    if (parts.length === 2) {
      const values = search.getAll('page');
      const page = discoveryPageNumber(values.length === 0 ? undefined : values.length === 1 ? values[0] : values);
      if (!page) return missing();
      const banks = discoveryBanksInLocale(listDiscoveryBanks(database()), locale);
      return page <= discoveryPageCount(banks) ? {status: 'ok', locale} : missing();
    }
    let slug: string;
    try { slug = decodeURIComponent(parts[2]); } catch { return missing(true); }
    return findDiscoveryBank(database(), locale, slug) ? {status: 'ok', locale} : missing(true);
  } catch {
    return {status: 'unavailable'};
  }
}

export function discoveryNotFound(locale: Locale, bank: boolean) {
  const copy = discoveryCopy[locale], message = bank ? copy.unavailable : copy.pageUnavailable;
  const href = bank ? `/discover/${locale}/banks` : `/discover/${locale}`, label = bank ? copy.viewBanks : copy.home;
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${message}</title></head><body style="font:16px system-ui;color:#1f2329;max-width:720px;margin:80px auto;padding:0 24px"><h1>${message}</h1><a href="${href}" style="color:#2563eb">${label}</a></body></html>`;
}
