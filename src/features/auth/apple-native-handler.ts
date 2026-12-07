import type { createAppleChallengeGuard } from './apple-challenge';

type Options = { baseURL: string; guard: ReturnType<typeof createAppleChallengeGuard>; allow: () => Promise<boolean> };
const noCache = { 'Cache-Control': 'no-store' };

/** Retain the browser cookie, but prevent automatic guest claim during social sign-up. */
export function withoutGuestClaim(request: Request): Request {
  const headers = new Headers(request.headers);
  const cookie = (headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .filter(part => part && part.slice(0, part.indexOf('=') < 0 ? part.length : part.indexOf('=')) !== 'sushua.guest').join('; ');
  if (cookie) headers.set('cookie', cookie); else headers.delete('cookie');
  return new Request(request, { headers });
}

export async function readAuthBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.clone().body!.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.length;
    if (size > 16384) { void reader.cancel(); return null; }
    chunks.push(next.value);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** Intercepts all native Apple ID-token exchanges before Better Auth verifies the token. */
export function withNativeAppleChallenge(handler: (request: Request) => Promise<Response>, options?: Options) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace(/^\/api\/auth/, '').replace(/\/+$/, '');
    if (path !== '/apple-native-challenge' && path !== '/sign-in/social' && path !== '/link-social') return handler(request);
    if (!options) return path === '/apple-native-challenge' ? new Response(null, { status: 404 }) : handler(request);
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: noCache });
    if (request.headers.get('origin') !== new URL(options.baseURL).origin) return new Response(null, { status: 403, headers: noCache });
    try {
      if (path === '/apple-native-challenge') {
        if (!await options.allow()) return new Response(null, { status: 429, headers: noCache });
        return Response.json({ nonce: await options.guard.issue() }, { headers: noCache });
      }
      const body = await readAuthBody(request);
      if (!body) return new Response(null, { status: 400, headers: noCache });
      if (body.provider !== 'apple') return handler(request);
      if (!await options.allow()) return new Response(null, { status: 429, headers: noCache });
      const token = body.idToken;
      if (Object.keys(body).some(key => !['provider', 'idToken'].includes(key)) || !token || typeof token !== 'object' ||
          Object.keys(token).some(key => !['token', 'nonce'].includes(key)) || !('token' in token) || typeof token.token !== 'string' ||
          !('nonce' in token) || typeof token.nonce !== 'string' || !await options.guard.consume(token.nonce))
        return new Response(null, { status: 401, headers: noCache });
      return handler(withoutGuestClaim(request));
    } catch {
      return new Response(null, { status: 503, headers: noCache });
    }
  };
}
