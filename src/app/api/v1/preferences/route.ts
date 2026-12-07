import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {readPreferences} from '@/i18n/preferences-server';
import {isLocale, isContentLocale, isInitialLocale, localeCookie, contentLocaleCookie} from '@/i18n/locale';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const privateHeaders = {'cache-control': 'private, no-store', vary: 'Cookie, Accept-Language'};
function fail(status: number, code: string) { return Response.json({error: {code}}, {status, headers: privateHeaders}); }
export async function GET(request: Request) {
  try { return Response.json({data: await readPreferences(request)}, {headers: privateHeaders}); }
  catch { return fail(503, 'preferences_unavailable'); }
}
export async function PUT(request: Request) {
  if (request.headers.get('origin') !== new URL(process.env.APP_URL ?? request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') return fail(403, 'forbidden');
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return fail(415, 'invalid_request');
  try {
    const reader = request.body?.getReader(); if (!reader) return fail(400, 'invalid_request');
    let size = 0; const chunks: Uint8Array[] = [];
    try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 1024) { await reader.cancel(); return fail(413, 'invalid_request'); } chunks.push(part.value); } }
    finally { reader.releaseLock(); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || Object.keys(body).sort().join(',') !== 'contentLocale,uiLocale' || !isLocale(body.uiLocale) || !isContentLocale(body.contentLocale)) return fail(400, 'invalid_locale');
    if(!isFeatureEnabled('multilingual_web')&&(!isInitialLocale(body.uiLocale)||(body.contentLocale!=='auto'&&!isInitialLocale(body.contentLocale)))){
      const current=await readPreferences(request);
      if(!current.hasSaved||(!isInitialLocale(body.uiLocale)&&current.preferences.uiLocale!==body.uiLocale)||(body.contentLocale!=='auto'&&!isInitialLocale(body.contentLocale)&&current.preferences.contentLocale!==body.contentLocale))return fail(400,'invalid_locale');
    }
    const identity = await getCurrentIdentityServer().resolveExisting(request);
    const expected = request.headers.get('x-expected-learner-id');
    if (expected && identity?.learnerId !== expected) return fail(409, 'learner_changed');
    if (identity) await getPostgresServerRuntime().withTenant(identity, ({query}) => query('SELECT save_language_preferences_v1($1,$2)', [body.uiLocale, body.contentLocale]));
    const response = Response.json({data: {preferences: body, learnerId: identity?.learnerId ?? null}}, {headers: privateHeaders});
    for (const [name, value] of [[localeCookie, body.uiLocale], [contentLocaleCookie, body.contentLocale]]) response.headers.append('set-cookie', `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`);
    return response;
  } catch (error) { return fail(error instanceof SyntaxError ? 400 : 503, error instanceof SyntaxError ? 'invalid_request' : 'preferences_unavailable'); }
}
