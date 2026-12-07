import type {MetadataRoute} from 'next';
import type {DatabaseSync} from 'node:sqlite';
import {isLocale, locales} from '@/i18n/locale';
import {listDiscoveryBanks} from './catalog';
import {discoveryBanksInLocale, discoveryPageCount} from './pagination';
import {bankDirectoryPath, bankPath, productPages, publicOrigin} from './seo';

export function discoverySitemap(db: DatabaseSync, origin = publicOrigin()): MetadataRoute.Sitemap {
  const banks = listDiscoveryBanks(db);
  const pages = locales.flatMap(locale => [
    ...productPages(locale, origin).map(page => ({url: page.url})),
    ...Array.from({length: discoveryPageCount(discoveryBanksInLocale(banks, locale)) - 1}, (_, index) => ({url: origin + bankDirectoryPath(locale, index + 2)})),
  ]);
  const details = banks.flatMap(bank => isLocale(bank.contentLanguage) ? [{url: origin + bankPath(bank.contentLanguage, bank.slug)}] : []);
  return [...pages, ...details];
}
