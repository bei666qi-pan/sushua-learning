import React from 'react';
import {notFound} from 'next/navigation';
import {isLocale, type Locale} from '@/i18n/locale';
import {brandForLocale} from '@/i18n/brand';
import {discoveryCopy, guideIds} from '@/features/discovery/content';
import {discoveryMetadata, discoveryPath, discoveryUrl, publicOrigin, safeJsonLd, websiteEntity} from '@/features/discovery/seo';

type Props = {params: Promise<{locale: string}>};
function localeOf(value: string): Locale { if (!isLocale(value)) notFound(); return value; }

export async function generateMetadata({params}: Props) {
  const locale = localeOf((await params).locale), copy = discoveryCopy[locale];
  return discoveryMetadata(locale, copy.title, copy.description);
}

export default async function DiscoveryHome({params}: Props) {
  const locale = localeOf((await params).locale), copy = discoveryCopy[locale], brand = brandForLocale(locale);
  const structured = {'@context': 'https://schema.org', '@graph': [
    websiteEntity(),
    {'@type': 'SoftwareApplication', '@id': `${publicOrigin()}/#application`, name: brand.name, applicationCategory: 'EducationalApplication', operatingSystem: 'Web', url: discoveryUrl(locale), description: copy.description},
  ]};
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html: safeJsonLd(structured)}}/>
    <section className="discovery-hero"><span className="discovery-eyebrow">{copy.label}</span><h1>{copy.title}</h1><p>{copy.description}</p><div className="discovery-actions"><a className="discovery-button" href="/home">{copy.start}</a><a className="discovery-text-link" href={discoveryPath(locale, '/banks')}>{copy.viewBanks} →</a></div></section>
    <section className="discovery-section"><h2>{copy.guidesTitle}</h2><div className="discovery-grid">{guideIds.map(id => <a className="discovery-card" href={discoveryPath(locale, `/guides/${id}`)} key={id}><h3>{copy.guides[id].title}</h3><p>{copy.guides[id].summary}</p><span className="discovery-text-link">→</span></a>)}</div></section>
    <section className="discovery-bank-section"><div><h2>{copy.banks}</h2><p>{copy.banksDescription}</p></div><a className="discovery-text-link" href={discoveryPath(locale, '/banks')}>{copy.viewBanks} →</a></section>
  </>;
}
