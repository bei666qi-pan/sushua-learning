import React from 'react';
import {notFound} from 'next/navigation';
import {isLocale, type Locale} from '@/i18n/locale';
import {getDb} from '@/lib/db';
import {publicBankDisplayTitle} from '@/features/public-banks/catalog';
import {findDiscoveryBank} from '@/features/discovery/catalog';
import {catalogLabels} from '@/features/discovery/labels';
import {discoveryCopy} from '@/features/discovery/content';
import {discoveryMetadata, discoveryPath} from '@/features/discovery/seo';

export const dynamic = 'force-dynamic';
type Props = {params: Promise<{locale: string; slug: string}>};
function read(locale: string, slug: string) {
  if (!isLocale(locale)) notFound();
  const bank = findDiscoveryBank(getDb(), locale, slug);
  if (!bank) notFound();
  return {locale: locale as Locale, bank, copy: discoveryCopy[locale]};
}
export async function generateMetadata({params}: Props) {
  const route = await params, {locale, bank, copy} = read(route.locale, route.slug), label = await catalogLabels(locale);
  const title = publicBankDisplayTitle(bank), description = `${title} · ${bank.subjects?.map(label).join(' · ')} · ${bank.question_count} ${copy.questions}`;
  return discoveryMetadata(locale, title, description, `/banks/${encodeURIComponent(bank.slug)}`, false);
}
export default async function DiscoveryBank({params}: Props) {
  const route = await params, {locale, bank, copy} = read(route.locale, route.slug), label = await catalogLabels(locale);
  return <article className="discovery-detail"><a className="discovery-back" href={discoveryPath(locale, '/banks')}>← {copy.banks}</a><h1>{publicBankDisplayTitle(bank)}</h1>
    <dl className="discovery-bank-info"><div><dt>{copy.subjects}</dt><dd>{bank.subjects?.map(label).join(' · ')}</dd></div>{!!bank.stages?.length && <div><dt>{copy.stages}</dt><dd>{bank.stages.map(label).join(' · ')}</dd></div>}<div><dt>{copy.questions}</dt><dd>{bank.question_count}</dd></div></dl>
    <a className="discovery-button" href={`/b/${encodeURIComponent(bank.slug)}`}>{copy.practice}</a>
  </article>;
}
