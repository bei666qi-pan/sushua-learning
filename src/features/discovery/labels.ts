import {messageKey} from '@/i18n/message-key';
import type {Locale} from '@/i18n/locale';

export async function catalogLabels(locale: Locale) {
  const messages = (await import(`../../../messages/${locale}.json`)).default.ui as Record<string, string>;
  return (value: string) => messages[messageKey(value)] || value;
}
