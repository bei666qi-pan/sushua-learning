import { readAuthBody, withoutGuestClaim } from './apple-native-handler';

/** QQ accepts only the opaque token issued to this mobile app, with no client profile. */
export function withNativeQQGuard(handler: (request: Request) => Promise<Response>, baseURL: string, allow?: () => Promise<boolean>) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (!allow || request.method !== 'POST' || !['/api/auth/sign-in/social', '/api/auth/link-social'].includes(path)) return handler(request);
    const body = await readAuthBody(request);
    if (!body) return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    if (body.provider !== 'qq') return handler(request);
    const token = body.idToken;
    if (request.headers.get('origin') !== new URL(baseURL).origin || Object.keys(body).some(key => !['provider', 'idToken'].includes(key)) ||
        !token || typeof token !== 'object' || Object.keys(token).some(key => key !== 'token') ||
        !('token' in token) || typeof token.token !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(token.token)) {
      return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    try {
      if (!await allow()) return new Response(null, { status: 429, headers: { 'Cache-Control': 'no-store' } });
      return await handler(withoutGuestClaim(request));
    } catch { return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
  };
}
