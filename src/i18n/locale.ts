export const locales = ['zh-CN', 'zh-Hant', 'en', 'ja', 'ko', 'es'] as const;
export type Locale = typeof locales[number];
export type ContentLocale = Locale | 'auto';
export type LanguagePreferences = {uiLocale: Locale; contentLocale: ContentLocale};
export const localeLabels: Record<Locale, string> = {'zh-CN': '简体中文', 'zh-Hant': '繁體中文', en: 'English', ja: '日本語', ko: '한국어', es: 'Español'};
export const localeCookie = 'sushua.locale';
export const contentLocaleCookie = 'sushua.content-locale';

export function isLocale(value: unknown): value is Locale { return typeof value === 'string' && (locales as readonly string[]).includes(value); }
export function isContentLocale(value: unknown): value is ContentLocale { return value === 'auto' || isLocale(value); }
export function isInitialLocale(value: Locale): boolean { return value === 'zh-CN' || value === 'en'; }
export function cookieValue(cookies: string | null, name: string) {
  return cookies?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
}
export function browserLocale(acceptLanguage: string | null): Locale {
  const languages = (acceptLanguage ?? '').split(',').map((part, index) => {
    const [language, ...parameters] = part.trim().split(';');
    const quality = parameters.find(p => /^q=/i.test(p.trim()));
    return {language, index, q: quality ? Number(quality.trim().slice(2)) : 1};
  }).filter(item => /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(item.language) && item.q > 0 && item.q <= 1)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  if (!languages.length) return 'zh-CN';
  for (const item of languages) {
    let tag: Intl.Locale;
    try { tag = new Intl.Locale(item.language); } catch { continue; }
    if (tag.language === 'zh') return tag.script === 'Hant' || (!tag.script && ['TW', 'HK', 'MO'].includes(tag.region ?? '')) ? 'zh-Hant' : 'zh-CN';
    if (tag.language === 'en' || tag.language === 'ja' || tag.language === 'ko' || tag.language === 'es') return tag.language;
  }
  return 'en';
}
export function requestPreferences(headers: Headers, multilingual = true): LanguagePreferences {
  const ui = cookieValue(headers.get('cookie'), localeCookie);
  const content = cookieValue(headers.get('cookie'), contentLocaleCookie);
  const selected=isLocale(ui) ? ui : browserLocale(headers.get('accept-language'));
  const uiLocale=multilingual||isInitialLocale(selected)?selected:selected==='zh-Hant'?'zh-CN':'en';
  return {uiLocale, contentLocale: isContentLocale(content)&&(multilingual||content==='auto'||isInitialLocale(content)) ? content : 'auto'};
}
export function outputLocale(preferences: LanguagePreferences): Locale {
  return preferences.contentLocale === 'auto' ? preferences.uiLocale : preferences.contentLocale;
}
/** Only new web clients send this header. Old native clients retain Chinese output. */
export function generationLocale(request: Request): Locale {
  const locale = request.headers.get('x-sushua-output-locale');
  if (locale !== null && !isLocale(locale)) throw Error('invalid_locale');
  return locale ?? 'zh-CN';
}
