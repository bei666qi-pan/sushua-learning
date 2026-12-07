import { withoutGuestClaim } from './apple-native-handler';

/** Native sign-up leaves the guest proof in place until the learner explicitly claims it. */
export function withNativeEmail(handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const target = url.pathname === '/api/auth/native-email/send' ? '/api/auth/email-otp/send-verification-otp'
      : url.pathname === '/api/auth/native-email/sign-in' ? '/api/auth/sign-in/email-otp' : null;
    if (!target) return handler(request);
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const safe = withoutGuestClaim(request);
    url.pathname = target;
    return handler(new Request(url, safe));
  };
}
