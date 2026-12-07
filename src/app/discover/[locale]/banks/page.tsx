import React from 'react';
import {notFound} from 'next/navigation';
import {isLocale, type Locale} from '@/i18n/locale';
import {publicBankDisplayTitle} from '@/features/public-banks/catalog';
import {getDb} from '@/lib/db';
import {listDiscoveryBanks} from '@/features/discovery/catalog';
import {discoveryBankPage, discoveryBanksInLocale, discoveryPageCount, discoveryPageNumber} from '@/features/discovery/pagination';
import {catalogLabels} from '@/features/discovery/labels';
import {discoveryCopy} from '@/features/discovery/content';
import {bankDirectoryPath, bankDirectorySuffix, bankPath, discoveryMetadata, discoveryPath} from '@/features/discovery/seo';

export const dynamic = 'force-dynamic';
type Props = {params: Promise<{locale: string}>; searchParams: Promise<{page?: string | string[]}>};
function localeOf(value: string): Locale { if (!isLocale(value)) notFound(); return value; }
function pageOf(value?: string | string[]) { const page = discoveryPageNumber(value); if (!page) notFound(); return page; }
export async function generateMetadata({params, searchParams}: Props) {
  const locale = localeOf((await params).locale), page = pageOf((await searchParams).page), copy = discoveryCopy[locale];
  return discoveryMetadata(locale, copy.banks, copy.banksDescription, bankDirectorySuffix(page), page === 1);
}
export default async function DiscoveryBanks({params, searchParams}: Props) {
  const locale = localeOf((await params).locale), page = pageOf((await searchParams).page), copy = discoveryCopy[locale], label = await catalogLabels(locale);
  const banks = discoveryBanksInLocale(listDiscoveryBanks(getDb()), locale), visible = discoveryBankPage(banks, page);
  if (page > 1 && !visible.length) notFound();
  const pageHref = (next: number) => bankDirectoryPath(locale, next);
  return <section className="discovery-detail"><a className="discovery-back" href={discoveryPath(locale)}>← {copy.home}</a><h1>{copy.banks}</h1><p className="discovery-lead">{copy.banksDescription}</p>
    {visible.length ? <ul className="discovery-bank-list">{visible.map(bank => <li key={bank.slug}><a className="discovery-card" href={bankPath(locale, bank.slug)}><h2>{publicBankDisplayTitle(bank)}</h2><div className="discovery-meta"><span>{bank.subjects?.map(label).join(' · ')}</span><span>{bank.question_count} {copy.questions}</span></div><span className="discovery-text-link">→</span></a></li>)}</ul> : <p>{copy.empty}</p>}
    {(page > 1 || page < discoveryPageCount(banks)) && <nav className="discovery-pagination" aria-label={copy.banks}>{page > 1 && <a className="discovery-text-link" href={pageHref(page - 1)}>{copy.previous}</a>}{page < discoveryPageCount(banks) && <a className="discovery-text-link" href={pageHref(page + 1)}>{copy.next}</a>}</nav>}
  </section>;
}
