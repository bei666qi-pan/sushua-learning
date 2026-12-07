import {localizedError} from './errors';
import {contentLocaleCookie, cookieValue, isLocale, localeCookie, type Locale} from './locale';
import {isAudioSourceLanguage, type AudioSourceLanguage} from '@/features/audio/source-language';
export function currentUiLocale(): Locale { const locale=typeof document !== 'undefined'?document.documentElement.lang:null; return isLocale(locale)?locale:'zh-CN'; }
export function multilingualAudioEnabled():boolean {return typeof document!=='undefined'&&document.documentElement.dataset.multilingualAudio==='true';}
export function currentOutputLocale(): Locale {
  if (typeof document === 'undefined') return 'zh-CN';
  const rendered = document.documentElement.dataset.outputLocale;
  const content = cookieValue(document.cookie, contentLocaleCookie), ui = cookieValue(document.cookie, localeCookie);
  return isLocale(rendered) ? rendered : isLocale(content) ? content : isLocale(ui) ? ui : currentUiLocale();
}
type RequestLanguage = {locale: Locale; uiLocale: Locale; audioSourceLanguage?: AudioSourceLanguage; savedAt: number};
const pendingLanguages = new Map<string, RequestLanguage>();
/** Fingerprints contain no bodies or credentials. Retain bounded receipts so uncertain retries keep their language. */
async function freezeRequestLanguage(url: URL, init: RequestInit, headers: Headers): Promise<RequestLanguage> {
  const requested=headers.get('x-sushua-output-locale');
  const requestedAudio=headers.get('x-sushua-audio-language');
  const audioSourceLanguage=isAudioSourceLanguage(requestedAudio)?requestedAudio:multilingualAudioEnabled()?'auto':undefined;
  const current:RequestLanguage = {locale: isLocale(requested)?requested:currentOutputLocale(), uiLocale: currentUiLocale(), ...(headers.get('x-sushua-legacy-audio')==='1'||!audioSourceLanguage?{}:{audioSourceLanguage}), savedAt: Date.now()};
  let id = headers.get('idempotency-key');
  if (!id && typeof init.body === 'string') {
    try { const body = JSON.parse(init.body); id = body.requestKey ?? body.requestId ?? body.idempotencyKey; } catch { /* Not a JSON generation request. */ }
  }
  if (typeof id !== 'string' || !id) return current;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([url.pathname, init.method, headers.get('x-expected-learner-id')??headers.get('x-sushua-learner-id'), id])));
  const prefix = 'sushua.request-language.';
  const key = prefix + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  let saved = pendingLanguages.get(key);
  try { const raw = localStorage.getItem(key); const prior = raw ? JSON.parse(raw) : null; if (isLocale(prior?.locale) && isLocale(prior?.uiLocale)) saved = prior; } catch { /* In-memory receipts still protect this page. */ }
  const frozen = saved ?? current;
  pendingLanguages.set(key, frozen);
  while (pendingLanguages.size > 512) pendingLanguages.delete(pendingLanguages.keys().next().value!);
  try {
    localStorage.setItem(key, JSON.stringify(frozen));
    const keys = Object.keys(localStorage).filter(name => name.startsWith(prefix));
    if (keys.length > 512) keys.filter(name => name !== key).map(name => {try{return {name,time:JSON.parse(localStorage.getItem(name)??'null')?.savedAt??0};}catch{return {name,time:0};}}).sort((a,b)=>a.time-b.time).slice(0,keys.length-512).forEach(entry=>localStorage.removeItem(entry.name));
  } catch { /* Never replace a usable response with a storage error. */ }
  return frozen;
}
export const localizedFetch: typeof fetch = async (input, init) => {
  if (typeof window === 'undefined') return fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/') || /^\/api\/(console|admin|analytics)\b/.test(url.pathname)) return fetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const frozen = method === 'GET' || method === 'HEAD' ? {locale: currentOutputLocale(), uiLocale: currentUiLocale()} : await freezeRequestLanguage(url, {...init, method}, headers);
  headers.delete('x-sushua-legacy-audio');
  headers.delete('x-sushua-audio-language');
  headers.set('x-sushua-ui-locale', frozen.uiLocale);
  headers.set('x-sushua-output-locale', frozen.locale);
  if('audioSourceLanguage' in frozen&&frozen.audioSourceLanguage)headers.set('x-sushua-audio-language',frozen.audioSourceLanguage);
  const response = await fetch(input, {...init, headers});
  // Drive errors use a bounded server vocabulary translated by the shared UI catalog.
  if (!response.ok && !url.pathname.startsWith('/api/v1/drive/') && currentUiLocale() !== 'zh-CN' && response.headers.get('content-type')?.includes('application/json')) {
    try {
      const body = await response.clone().json();
      const message = localizedError(currentUiLocale(), body?.error?.code ?? body?.code, response.status);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (body.error && typeof body.error === 'object') body.error = {...body.error, message};
        else if (typeof body.error === 'string' && !/^[a-z][a-z0-9_:-]*$/i.test(body.error)) body.error = message;
        if ('message' in body) body.message = message;
        const nextHeaders = new Headers(response.headers); nextHeaders.delete('content-length'); nextHeaders.delete('content-encoding');
        return Response.json(body, {status: response.status, headers: nextHeaders});
      }
    } catch { /* Keep an unreadable response available to the caller. */ }
  }
  return response;
};
