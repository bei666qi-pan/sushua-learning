import type {Locale} from '@/i18n/locale';
import type {PublicBank} from '@/features/public-banks/catalog';

export const discoveryPageSize = 24;

/** Invalid and outlandish page numbers are never treated as the first page. */
export function discoveryPageNumber(value: string | string[] | null | undefined): number | null {
  if (value == null) return 1;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : null;
}

export function discoveryBanksInLocale(banks: PublicBank[], locale: Locale): PublicBank[] {
  return banks.filter(bank => bank.contentLanguage === locale);
}

export function discoveryPageCount(banks: PublicBank[]): number {
  return Math.max(1, Math.ceil(banks.length / discoveryPageSize));
}

export function discoveryBankPage(banks: PublicBank[], page: number): PublicBank[] {
  return banks.slice((page - 1) * discoveryPageSize, page * discoveryPageSize);
}
