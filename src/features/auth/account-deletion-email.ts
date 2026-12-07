import {createHmac, randomInt} from 'node:crypto';
import {readCourseBody} from '../courses/request-body';

type Identity = {userId: string; sessionId: string};
type Dependencies = {
  enabled: boolean;
  identity(request: Request): Promise<Identity | null>;
  email(userId: string): Promise<string | null>;
  allow(userId: string, action: 'send' | 'verify'): Promise<boolean>;
  send(email: string, code: string): Promise<void>;
  store(identity: Identity, email: string, code: string): Promise<void>;
  consume(identity: Identity, email: string, code: string): Promise<boolean>;
  issue(identity: Identity): Promise<string>;
};

/** Dedicated deletion codes never share the sign-in OTP namespace. */
export function deletionEmailDigest(secret: string, identity: Identity, email: string, code: string) {
  return createHmac('sha256', secret).update(JSON.stringify([identity.userId, identity.sessionId, email, code])).digest('hex');
}

export function createDeletionEmailHandler(input: Dependencies) {
  const json = (body: unknown, status = 200) => Response.json(body, {status, headers: {'cache-control': 'private, no-store', vary: 'Cookie'}});
  return async (request: Request, action: 'send' | 'verify') => {
    if (!input.enabled) return json({error: {code: 'not_found'}}, 404);
    if (request.method !== 'POST') return json({error: {code: 'method_not_allowed'}}, 405);
    if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') return json({error: {code: 'invalid_origin'}}, 403);
    try {
      const identity = await input.identity(request);
      if (!identity) return json({error: {code: 'authentication_required'}}, 401);
      if (!await input.allow(identity.userId, action)) return json({error: {code: 'rate_limited', message: '操作过于频繁，请稍后重试。'}}, 429);
      const email = await input.email(identity.userId);
      if (!email) return json({error: {code: 'email_unavailable', message: '当前账号没有已验证的邮箱。'}}, 400);
      if (action === 'send') {
        const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
        await input.store(identity, email, code);
        try { await input.send(email, code); } catch {
          await input.consume(identity, email, code);
          throw Error('email_delivery_failed');
        }
        const latest = await input.identity(request);
        if (!latest || latest.userId !== identity.userId || latest.sessionId !== identity.sessionId) return json({error: {code: 'identity_changed'}}, 401);
        return json({data: {sent: true}});
      }
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({error: {code: 'invalid_request'}}, 400);
      let code: unknown;
      try { code = JSON.parse((await readCourseBody(request, 1024)).toString('utf8'))?.code; } catch { return json({error: {code: 'invalid_request'}}, 400); }
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return json({error: {code: 'invalid_request'}}, 400);
      if (!await input.consume(identity, email, code)) return json({error: {code: 'verification_failed', message: '验证码无效或已过期。'}}, 401);
      const latest = await input.identity(request);
      if (!latest || latest.userId !== identity.userId || latest.sessionId !== identity.sessionId || await input.email(identity.userId) !== email) return json({error: {code: 'identity_changed'}}, 401);
      return json({data: {proof: await input.issue(identity), expiresInSeconds: 300}});
    } catch {
      return json({error: {code: 'verification_unavailable', message: '暂时无法验证邮箱，请稍后重试。'}}, 503);
    }
  };
}
