import React from 'react';
import {brandForLocale} from '@/i18n/brand';
import {locales, localeLabels, type Locale} from '@/i18n/locale';
import {AnalyticsObserver} from '@/features/analytics/tracker-observer';
import {discoveryCopy, guideIds} from './content';
import {discoveryPath} from './seo';

export function DiscoveryShell({locale, children}: {locale: Locale; children: React.ReactNode}) {
  const copy = discoveryCopy[locale], brand = brandForLocale(locale);
  return <div className="discovery-shell">
    <a className="discovery-skip" href="#discovery-main">{copy.skip}</a>
    <header className="discovery-header"><div className="discovery-header-inner">
      <a className="discovery-brand" href={discoveryPath(locale)}><img src="/logo.png" width="32" height="32" alt=""/><span>{brand.name}</span></a>
      <nav className="discovery-nav" aria-label={copy.guidesTitle}>
        {guideIds.map(id => <a key={id} href={discoveryPath(locale, `/guides/${id}`)}>{copy.guides[id].title}</a>)}
        <a href={discoveryPath(locale, '/banks')}>{copy.banks}</a>
      </nav>
      <div className="discovery-header-actions"><details className="discovery-language"><summary aria-label={copy.language}>{localeLabels[locale]}</summary><div>{locales.map(language => <a key={language} lang={language} href={discoveryPath(language)}>{localeLabels[language]}</a>)}</div></details><a className="discovery-button discovery-button-small" href="/home">{copy.start}</a></div>
    </div></header>
    <main id="discovery-main" className="discovery-main">{children}</main>
    <footer className="discovery-footer"><span>{brand.name}</span><a href={discoveryPath(locale, '/banks')}>{copy.banks}</a><a href="/privacy">{copy.privacy}</a></footer>
    <AnalyticsObserver/>
  </div>;
}
