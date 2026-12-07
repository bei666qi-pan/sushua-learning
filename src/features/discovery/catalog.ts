import type {DatabaseSync} from 'node:sqlite';
import {parseCatalog, publicBankDisplayTitle, type PublicBank} from '@/features/public-banks/catalog';
import {isLocale, type Locale} from '@/i18n/locale';

type Row = {slug: string; title: string; language: string; result_json: string; question_count: number};
const select = `SELECT b.slug,b.title,l.language,c.result_json,
  (SELECT count(*) FROM questions q WHERE q.bank_id=b.id) question_count
  FROM banks b JOIN bank_catalog c ON c.bank_id=b.id AND c.status='ready'
  JOIN public_bank_languages l ON l.bank_id=b.id
  WHERE b.visibility='public' AND b.slug!='demo'`;

function fromRow(row: Row): PublicBank | undefined {
  if (!isLocale(row.language)) return;
  try {
    const catalog = parseCatalog(JSON.parse(row.result_json), row.language);
    const bank: PublicBank = {slug: row.slug, title: row.title, contentLanguage: row.language, question_count: Number(row.question_count), catalogStatus: 'ready', ...catalog};
    return publicBankDisplayTitle(bank) && bank.question_count! > 0 ? bank : undefined;
  } catch { return; }
}

/** Only metadata already admitted to the public gallery is exposed. */
export function findDiscoveryBank(db: DatabaseSync, locale: Locale, slug: string): PublicBank | undefined {
  const row = db.prepare(`${select} AND l.language=? AND b.slug=?`).get(locale, slug) as Row | undefined;
  return row ? fromRow(row) : undefined;
}

export function listDiscoveryBanks(db: DatabaseSync): PublicBank[] {
  return (db.prepare(`${select} ORDER BY b.id DESC`).all() as Row[]).map(fromRow).filter((bank): bank is PublicBank => !!bank);
}
