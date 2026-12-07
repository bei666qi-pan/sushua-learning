import {getLocale, getTranslations} from 'next-intl/server';
import {messageKey} from './message-key';
import {brandName} from './brand';
export async function getUiText() {
  const [translate, locale] = await Promise.all([getTranslations('ui'), getLocale()]);
  return (text: string, values?: Record<string, string | number>) => {
    const key = messageKey(text);
    return translate.has(key) ? translate(key, {...values, brand: brandName(locale)}) : text;
  };
}
