import '@/features/courses/note-stream.css';
import {EnergyProvider} from '@/features/energy/client';
import {LearningVisualListener} from '@/features/visuals/listener';
import {AnalyticsObserver} from '@/features/analytics/tracker-observer';
import {OperationalReporter} from '@/features/operations/reporter';
import {runtimeDiagnosticDeadline} from '@/features/operations/runtime-diagnostic';
import {ActivityTracker} from "@/features/engagement/activity-tracker";
import {getLocale, getMessages} from 'next-intl/server';
import {getRequestPreferences} from '@/i18n/request-preferences';
import {brandForLocale} from '@/i18n/brand';
import {LanguageProvider} from '@/i18n/client';
import type { Metadata, Viewport } from "next";
import {AppShell} from "@/components/study/app-shell";
import {getStudyCapabilities} from "@/features/workspace/study-capabilities";
import {AnnotationsProvider} from '@/features/annotations/provider';
import {headers} from 'next/headers';
import {isLocale} from '@/i18n/locale';
import {DiscoveryShell} from '@/features/discovery/shell';
import {safeJsonLd, websiteEntity} from '@/features/discovery/seo';
import {NextIntlClientProvider} from 'next-intl';
import {messageKey} from '@/i18n/message-key';

import 'react-swipeable-list/dist/styles.css';
import "./globals.css";
import './discovery.css';
import "@/features/uploads/waiting-games.css";
import '@/features/visuals/visuals.css';
import "@/features/courses/link-importer.css";
import { isFeatureEnabled } from "@/lib/feature-flags";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders=await headers(), publicLocale=requestHeaders.get('x-sushua-discovery-locale');
  const brand=brandForLocale(isLocale(publicLocale)?publicLocale:await getLocale());
  return {
  title: `${brand.name} — ${brand.tagline}`,
  description: brand.description,
  ...(requestHeaders.get('x-sushua-noindex')==='1'?{robots:{index:false,follow:false}}:{}),
  ...(requestHeaders.get('x-sushua-root-document')==='1'?{other:{'baidu-site-verification':'codeva-ZE85R3sT5W','msvalidate.01':'78869C9F37F6C479A6221B51DFA1D8FC'}}:{}),
  // favicon.ico / icon.png / apple-icon.png 用 Next.js App Router 文件约定,自动生成
  manifest: "/manifest.webmanifest",
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f7f8fa",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders=await headers(), publicLocale=requestHeaders.get('x-sushua-discovery-locale');
  if(isLocale(publicLocale)) {
    const dictionary=(await import(`../../messages/${publicLocale}.json`)).default.ui as Record<string,string>;
    const loadingKey=messageKey('正在读取课程');
    const messages={ui:{[loadingKey]:dictionary[loadingKey]??'正在读取课程'}};
    return <html lang={publicLocale}><body><NextIntlClientProvider locale={publicLocale} messages={messages} timeZone="Asia/Shanghai"><DiscoveryShell locale={publicLocale}>{children}</DiscoveryShell></NextIntlClientProvider></body></html>;
  }
  const [locale, messages] = await Promise.all([getLocale(),getMessages()]);
  const {preferences, learnerId} = await getRequestPreferences();
  const authEnabled = isFeatureEnabled("guest_claim");
  const workspaceEnabled = isFeatureEnabled("workspace_library");
  const multilingualEnabled = isFeatureEnabled('multilingual_web');
  const multilingualAudioEnabled = isFeatureEnabled('multilingual_audio');
  return (
    <html lang={locale} data-multilingual={multilingualEnabled?'true':'false'} data-multilingual-audio={multilingualAudioEnabled?'true':'false'} data-output-locale={preferences.contentLocale === "auto" ? preferences.uiLocale : preferences.contentLocale} data-scroll-behavior="smooth">
      <body className="min-h-screen flex flex-col">
        {requestHeaders.get('x-sushua-root-document')==='1'&&<script type="application/ld+json" dangerouslySetInnerHTML={{__html:safeJsonLd({'@context':'https://schema.org',...websiteEntity()})}}/>}
        <LanguageProvider initialPreferences={preferences} initialMessages={messages} initialLearnerId={learnerId} multilingualEnabled={multilingualEnabled} multilingualAudioEnabled={multilingualAudioEnabled}><EnergyProvider><AppShell capabilities={getStudyCapabilities()} authEnabled={authEnabled} courseEnabled={isFeatureEnabled("course_space_v2")} recordingEnabled={isFeatureEnabled('course_progressive_learning')}>
          {workspaceEnabled && <ActivityTracker/>}
          <OperationalReporter runtimeDiagnosticUntil={runtimeDiagnosticDeadline(process.env.SUSHUA_RUNTIME_DIAGNOSTICS_WINDOW)}/><AnalyticsObserver/><LearningVisualListener/>
          <AnnotationsProvider enabled={isFeatureEnabled('question_annotations')} notebookEnabled={isFeatureEnabled('course_notebooks')} authEnabled={authEnabled}>{children}</AnnotationsProvider>
        </AppShell></EnergyProvider></LanguageProvider>
      </body>
    </html>
  );
}
