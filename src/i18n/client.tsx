'use client';
import React, {createContext, useCallback, useContext, useEffect, useRef, useState} from 'react';
import {useRouter} from 'next/navigation';
import {NextIntlClientProvider} from 'next-intl';
import {Globe2} from 'lucide-react';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {cookieValue, localeCookie, isContentLocale, isInitialLocale, isLocale, locales, localeLabels, outputLocale, type LanguagePreferences, type Locale} from './locale';
import {localizedError} from './errors';

type Messages = NonNullable<React.ComponentProps<typeof NextIntlClientProvider>['messages']>;
type LanguageState = {preferences: LanguagePreferences; multilingualEnabled:boolean; multilingualAudioEnabled:boolean; pending: boolean; error: string; save: (preferences: LanguagePreferences) => Promise<void>};
const LanguageContext = createContext<LanguageState | null>(null);
const languageCopy:Record<Locale,{language:string;interface:string;content:string;auto:string}>={
 'zh-CN':{language:'语言',interface:'界面语言',content:'学习内容语言',auto:'跟随界面'},
 'zh-Hant':{language:'語言',interface:'介面語言',content:'學習內容語言',auto:'跟隨介面'},
 en:{language:'Language',interface:'Interface language',content:'Learning content language',auto:'Match interface'},
 ja:{language:'言語',interface:'表示言語',content:'学習内容の言語',auto:'表示言語に合わせる'},
 ko:{language:'언어',interface:'화면 언어',content:'학습 콘텐츠 언어',auto:'화면 언어 따르기'},
 es:{language:'Idioma',interface:'Idioma de la interfaz',content:'Idioma del contenido de estudio',auto:'Usar idioma de la interfaz'},
};
async function loadMessages(locale: Locale): Promise<Messages> { return (await import(`../../messages/${locale}.json`)).default; }
export function LanguageProvider({children, initialPreferences, initialMessages, initialLearnerId = null,multilingualEnabled=false,multilingualAudioEnabled=false}: {children: React.ReactNode; initialPreferences: LanguagePreferences; initialMessages: Messages; initialLearnerId?: string | null; multilingualEnabled?:boolean; multilingualAudioEnabled?:boolean}) {
  const router = useRouter();
  const [preferences, setPreferences] = useState(initialPreferences), [messages,setMessages]=useState<Messages>(initialMessages), [pending, setPending] = useState(false), [error, setError] = useState('');
  const learner = useRef<string | null>(initialLearnerId), busy = useRef(false), version = useRef(0);
  useEffect(() => { document.documentElement.lang = preferences.uiLocale; document.documentElement.dataset.outputLocale = outputLocale(preferences); }, [preferences]);
  useEffect(() => {
    let disposed = false; const revision = version.current;
    fetch('/api/v1/preferences', {cache: 'no-store', signal: AbortSignal.timeout(10000)}).then(async response => {
      if (!response.ok) return;
      const {data} = await response.json();
      if (disposed || revision !== version.current || !isLocale(data?.preferences?.uiLocale) || !isContentLocale(data?.preferences?.contentLocale)) return;
      const nextMessages = data.preferences.uiLocale===initialPreferences.uiLocale ? initialMessages : await loadMessages(data.preferences.uiLocale);
      if(disposed || revision!==version.current)return;
      learner.current = data.learnerId; setMessages(nextMessages); setPreferences(data.preferences);
      if (data.learnerId && !data.hasSaved && isLocale(cookieValue(document.cookie, localeCookie))) void save(data.preferences);
    }).catch(() => {});
    return () => { disposed = true; };
  }, [initialLearnerId]);
  const save = useCallback(async (next: LanguagePreferences) => {
    if (busy.current) return;
    busy.current = true; version.current++; setPending(true); setError('');
    try {
      const nextMessages = next.uiLocale===preferences.uiLocale ? messages : await loadMessages(next.uiLocale);
      const response = await fetch('/api/v1/preferences', {method: 'PUT', headers: {'content-type': 'application/json', ...(learner.current ? {'x-expected-learner-id': learner.current} : {})}, body: JSON.stringify(next), signal: AbortSignal.timeout(10000)});
      const {data} = await response.json();
      if (!response.ok || data?.preferences?.uiLocale !== next.uiLocale || data?.preferences?.contentLocale !== next.contentLocale || learner.current && data.learnerId !== learner.current) throw Error('preferences_unavailable');
      learner.current = data.learnerId; setMessages(nextMessages); setPreferences(next); router.refresh();
    } catch { setError(localizedError(preferences.uiLocale, 'preferences_unavailable', 0)); }
    finally { busy.current = false; setPending(false); }
  }, [messages, preferences.uiLocale, router]);
  return <LanguageContext.Provider value={{preferences, multilingualEnabled, multilingualAudioEnabled, pending, error, save}}><NextIntlClientProvider locale={preferences.uiLocale} messages={messages} timeZone="Asia/Shanghai">{children}</NextIntlClientProvider></LanguageContext.Provider>;
}
export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw Error('language_provider_missing');
  return context;
}
export function LanguageSwitch() {
  const {preferences, multilingualEnabled, pending, error, save} = useLanguage();
  const options=locales.filter(locale=>multilingualEnabled||isInitialLocale(locale)||locale===preferences.uiLocale);
  return <span className="language-switch"><Select value={preferences.uiLocale} disabled={pending} onValueChange={value=>void save({...preferences,uiLocale:value as Locale})}>
    <SelectTrigger className="language-switch-trigger" aria-label={languageCopy[preferences.uiLocale].language}><Globe2 className="language-switch-globe" aria-hidden="true"/><span className="language-switch-current"><SelectValue>{localeLabels[preferences.uiLocale]}</SelectValue></span></SelectTrigger>
    <SelectContent className="language-switch-menu" align="end">{options.map(locale=><SelectItem key={locale} value={locale}><span lang={locale}>{localeLabels[locale]}</span></SelectItem>)}</SelectContent>
  </Select>{error && <span role="alert">{error}</span>}</span>;
}
export function LanguageSettings() {
  const {preferences, multilingualEnabled, pending, error, save} = useLanguage(), copy=languageCopy[preferences.uiLocale];
  const options=locales.filter(locale=>multilingualEnabled||isInitialLocale(locale)||locale===preferences.uiLocale||locale===preferences.contentLocale).map(locale=><option key={locale} value={locale}>{localeLabels[locale]}</option>);
  return <section className="language-settings" aria-label={copy.language}>
    <label>{copy.interface}<select value={preferences.uiLocale} disabled={pending} onChange={event => void save({...preferences, uiLocale: event.target.value as Locale})}>{options}</select></label>
    <label>{copy.content}<select value={preferences.contentLocale} disabled={pending} onChange={event => void save({...preferences, contentLocale: event.target.value as LanguagePreferences['contentLocale']})}><option value="auto">{copy.auto}</option>{options}</select></label>
    {error && <p role="alert">{error}</p>}
  </section>;
}
export {currentOutputLocale} from './browser';
