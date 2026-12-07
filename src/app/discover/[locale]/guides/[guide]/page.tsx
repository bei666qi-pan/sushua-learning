import React from 'react';
import {notFound} from 'next/navigation';
import {isLocale, type Locale} from '@/i18n/locale';
import {discoveryCopy} from '@/features/discovery/content';
import {discoveryMetadata, discoveryPath, isGuideId} from '@/features/discovery/seo';

type Props = {params: Promise<{locale: string; guide: string}>};
function read(locale: string, guide: string) {
  if (!isLocale(locale) || !isGuideId(guide)) notFound();
  return {locale: locale as Locale, guide, copy: discoveryCopy[locale]};
}
export async function generateMetadata({params}: Props) {
  const route = await params, {locale, guide, copy} = read(route.locale, route.guide);
  return discoveryMetadata(locale, copy.guides[guide].title, copy.guides[guide].summary, `/guides/${guide}`);
}
export default async function DiscoveryGuide({params}: Props) {
  const route = await params, {locale, guide, copy} = read(route.locale, route.guide), content = copy.guides[guide];
  return <article className="discovery-detail"><a className="discovery-back" href={discoveryPath(locale)}>← {copy.home}</a><h1>{content.title}</h1><p className="discovery-lead">{content.summary}</p><ol className="discovery-steps">{content.steps.map((step, index) => <li key={step}><span>{String(index + 1).padStart(2, '0')}</span>{step}</li>)}</ol><a className="discovery-button" href={content.href}>{content.action}</a></article>;
}
