import {createHash, randomBytes} from 'node:crypto';
import {closeSync, mkdirSync, openSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {isLocale, locales} from '@/i18n/locale';
import {listDiscoveryBanks} from './catalog';
import {discoveryCopy} from './content';
import {discoveryBankPage, discoveryBanksInLocale, discoveryPageCount} from './pagination';
import {bankDirectoryPath, bankPath, productPages, publicOrigin} from './seo';

const keyPattern = /^[a-zA-Z0-9-]{8,128}$/;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The published verification key persists with the existing app data volume. */
export function indexNowKey(): string | undefined {
  if (process.env.INDEXNOW_ENABLED !== 'true') return;
  const dir = process.env.DATA_DIR || join(process.cwd(), 'data'), path = join(dir, 'indexnow-key.txt');
  mkdirSync(dir, {recursive: true});
  try {
    const descriptor = openSync(path, 'wx', 0o600);
    try { writeFileSync(descriptor, randomBytes(16).toString('hex'), 'utf8'); } finally { closeSync(descriptor); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const key = readFileSync(path, 'utf8').trim();
  if (!keyPattern.test(key)) throw Error('indexnow_invalid_key');
  return key;
}

export function indexNowSnapshot(db: DatabaseSync, origin = publicOrigin()): Map<string, string> {
  const pages = new Map<string, string>(), banks = listDiscoveryBanks(db);
  for (const locale of locales) for (const page of productPages(locale, origin)) pages.set(page.url, hash({page, content: discoveryCopy[locale]}));
  for (const locale of locales) {
    const localized = discoveryBanksInLocale(banks, locale);
    for (let page = 1; page <= discoveryPageCount(localized); page++) {
      pages.set(origin + bankDirectoryPath(locale, page), hash({copy: discoveryCopy[locale], page, banks: discoveryBankPage(localized, page)}));
    }
  }
  for (const bank of banks) {
    if (!isLocale(bank.contentLanguage)) continue;
    pages.set(origin + bankPath(bank.contentLanguage, bank.slug), hash(bank));
  }
  return pages;
}

/** Submit only changed public URLs and URLs that were previously public. */
export async function syncIndexNow(db: DatabaseSync, key: string, fetcher: typeof fetch = fetch, origin = publicOrigin()) {
  const host = new URL(origin);
  if (host.protocol !== 'https:' || !keyPattern.test(key)) throw Error('indexnow_invalid_configuration');
  db.exec('CREATE TABLE IF NOT EXISTS discovery_indexnow_snapshot (url TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)');
  const current = indexNowSnapshot(db, origin);
  const previous = new Map((db.prepare('SELECT url,fingerprint FROM discovery_indexnow_snapshot').all() as {url:string;fingerprint:string}[]).map(row => [row.url, row.fingerprint]));
  const changed = [...current].filter(([url, fingerprint]) => previous.get(url) !== fingerprint).map(([url]) => url);
  const removed = [...previous.keys()].filter(url => !current.has(url));
  const urls = [...changed, ...removed].filter(url => new URL(url).origin === host.origin).slice(0, 10000);
  if (!urls.length) return {submitted: 0, status: null};
  const response = await fetcher('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: {'content-type': 'application/json; charset=utf-8'},
    body: JSON.stringify({host: host.host, key, keyLocation: `${host.origin}/indexnow-key.txt`, urlList: urls}),
    signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  await response.body?.cancel();
  if (!response.ok) throw Error(`indexnow_http_${response.status}`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const upsert = db.prepare('INSERT INTO discovery_indexnow_snapshot(url,fingerprint) VALUES(?,?) ON CONFLICT(url) DO UPDATE SET fingerprint=excluded.fingerprint');
    const remove = db.prepare('DELETE FROM discovery_indexnow_snapshot WHERE url=?');
    for (const url of urls) { const fingerprint = current.get(url); if (fingerprint) upsert.run(url, fingerprint); else remove.run(url); }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {submitted: urls.length, status: response.status};
}
