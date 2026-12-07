import {getRequestConfig} from 'next-intl/server';
import {getRequestPreferences} from './request-preferences';
export default getRequestConfig(async () => {
  const {preferences} = await getRequestPreferences();
  const messages = await import(`../../messages/${preferences.uiLocale}.json`).catch(() => import('../../messages/en.json'));
  return {locale: preferences.uiLocale, messages: messages.default, timeZone: 'Asia/Shanghai'};
});
