import {isIP} from 'node:net';
import {open, type CountryResponse, type Reader} from 'maxmind';
import {clientIp} from '@/lib/ratelimit';
import {isLocale} from '@/i18n/locale';

let database: Promise<Reader<CountryResponse>> | undefined;
let openedPath: string | undefined;
function normalizedIp(ip:string){return /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]??ip;}
export function usablePublicIp(ip: string) {
  ip=normalizedIp(ip);
  if (!isIP(ip)) return false;
  if (ip.includes(':')) return !/^(?:::|::1$|f[cd]|fe[89ab]|ff|2001:db8:)/i.test(ip) && !/^::ffff:/i.test(ip);
  const [a,b] = ip.split('.').map(Number);
  return a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127);
}
const regionNames = new Intl.DisplayNames(['en'], {type:'region', fallback:'none'});
export function isCountryCode(code: unknown): code is string {
  return typeof code === 'string' && /^[A-Z]{2}$/.test(code) && !['ZZ','EU','UN','EZ','QO','XA','XB'].includes(code) && !!regionNames.of(code);
}
export function regionForCountry(code: string | null | undefined) { return code === 'CN' ? 'domestic' : isCountryCode(code) ? 'overseas' : 'unknown'; }
export async function readAccessRegion(request: Request) {
  const locale = request.headers.get('x-sushua-ui-locale');
  let countryCode: string | null = null;
  const ip = normalizedIp(clientIp(request)), path = process.env.GEOIP_COUNTRY_DB;
  if (path && usablePublicIp(ip)) {
    try {
      if (path !== openedPath) { database = undefined; openedPath = path; }
      database ??= open<CountryResponse>(path, {watchForUpdates: true}).catch(error => { database = undefined; throw error; });
      const code = (await database).get(ip)?.country?.iso_code;
      if (isCountryCode(code)) countryCode = code;
    } catch { /* Enrichment must never prevent a learning action or erase known geography. */ }
  }
  return {countryCode, uiLocale: isLocale(locale) ? locale : null};
}
