import type {Metadata} from 'next';
import {locales, type Locale} from '@/i18n/locale';
import {brandForLocale} from '@/i18n/brand';
import {discoveryCopy, guideIds, type GuideId} from './content';

export function publicOrigin() {
  try {
    const url = new URL(process.env.APP_URL || 'https://sushua.versecraft.cn');
    if (url.protocol === 'https:' || (process.env.NODE_ENV !== 'production' && url.protocol === 'http:')) return url.origin;
  } catch { /* Use the verified production origin. */ }
  return 'https://sushua.versecraft.cn';
}

export function discoveryPath(locale: Locale, suffix = '') { return `/discover/${locale}${suffix}`; }
export function discoveryUrl(locale: Locale, suffix = '') { return publicOrigin() + discoveryPath(locale, suffix); }
export function bankPath(locale: Locale, slug: string) { return discoveryPath(locale, `/banks/${encodeURIComponent(slug)}`); }
export function bankDirectorySuffix(page = 1) { return `/banks${page > 1 ? `?page=${page}` : ''}`; }
export function bankDirectoryPath(locale: Locale, page = 1) { return discoveryPath(locale, bankDirectorySuffix(page)); }

/** A site has one identity even when its product names are localized. */
export function websiteEntity() {
  return {'@type': 'WebSite', '@id': `${publicOrigin()}/#website`, url: `${publicOrigin()}/`, name: '速刷', alternateName: ['StudySwoop', 'さくまな', '쏙공부', 'Estudio Ágil']};
}

export function discoveryMetadata(locale: Locale, title: string, description: string, suffix = '', alternates = true): Metadata {
  const url = discoveryUrl(locale, suffix), brand = brandForLocale(locale);
  return {
    title: `${title} · ${brand.name}`,
    description,
    alternates: {canonical: url, ...(alternates ? {languages: Object.fromEntries([...locales.map(language => [language, discoveryUrl(language, suffix)]), ['x-default', discoveryUrl('zh-CN', suffix)]])} : {})},
    openGraph: {type: 'website', url, title: `${title} · ${brand.name}`, description, siteName: brand.name, images: [{url: `${publicOrigin()}/logo.png`}]},
    twitter: {card: 'summary', title: `${title} · ${brand.name}`, description, images: [`${publicOrigin()}/logo.png`]},
    robots: {index: true, follow: true},
  };
}

export function productPages(locale: Locale, origin = publicOrigin()) {
  const copy = discoveryCopy[locale];
  return [
    {url: origin + discoveryPath(locale), title: copy.title, description: copy.description},
    ...guideIds.map(id => ({url: origin + discoveryPath(locale, `/guides/${id}`), title: copy.guides[id].title, description: copy.guides[id].summary})),
    {url: origin + discoveryPath(locale, '/banks'), title: copy.banks, description: copy.banksDescription},
  ];
}

export function isGuideId(value: string): value is GuideId { return (guideIds as readonly string[]).includes(value); }

/** Escaping '<' prevents user-controlled titles from ending a JSON-LD script. */
export function safeJsonLd(value: unknown) { return JSON.stringify(value).replace(/</g, '\\u003c'); }
