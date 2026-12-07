import {useLocale, useTranslations} from 'next-intl';
import {messageKey} from './message-key';
import {isLocalizedError,localizedError} from './errors';
import {isLocale} from './locale';
import {brandName} from './brand';
export {messageKey} from './message-key';
export function useUiText() {
  const translate = useTranslations('ui'), locale = useLocale();
  const text = (source: string, values?: Record<string, string | number>) => {
    const key = messageKey(source);
    return translate.has(key) ? translate(key, {...values, brand: brandName(locale)}) : source;
  };
  return Object.assign(text, {locale, error: (source: string, code?: string) => {
    if (locale === 'zh-CN' || !source) return source;
    const language=isLocale(locale)?locale:'en';
    return translate.has(messageKey(source)) ? text(source) : isLocalizedError(language,source)?source:localizedError(language, code, 0);
  }});
}
