import { readCourseBody } from '../courses/request-body';

type Proof = { learnerId: string; tokenHash: string };
type Dependencies = {
  enabled: boolean;
  readUser(request: Request): Promise<{ id: string; learnerId: string } | null>;
  proof(cookie: string): Promise<Proof | undefined>;
  hold(userId: string, proof: Proof): Promise<'held' | 'already_held'>;
  pending(userId: string): Promise<unknown[]>;
};

export function createGuestHoldHandler(input: Dependencies) {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store', vary: 'Cookie' } });
  return async (request: Request) => {
    if (!input.enabled) return json({ error: { code: 'not_found' } }, 404);
    if (request.method !== 'POST' && request.method !== 'GET') return json({ error: { code: 'method_not_allowed' } }, 405);
    if (request.method === 'POST' && (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site'))
      return json({ error: { code: 'invalid_origin' } }, 403);
    try {
      const user = await input.readUser(request);
      if (!user) return json({ error: { code: 'authentication_required' } }, 401);
      if (request.method === 'GET') {
        const items = await input.pending(user.id);
        return json({ data: { learnerId: user.learnerId, items: items.slice(0, 100), hasMore: items.length > 100 } });
      }
      const cookie = (request.headers.get('cookie') ?? '').split(';').map(s => s.trim())
        .find(s => s.startsWith('sushua.guest='))?.slice('sushua.guest='.length);
      if (!cookie) return json({ data: { status: 'no_guest' } });
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: { code: 'invalid_request' } }, 400);
      let expected: unknown, expectedAccount: unknown;
      try { const body = JSON.parse((await readCourseBody(request, 1024)).toString('utf8')); expected = body?.guestId; expectedAccount = body?.learnerId; }
      catch { return json({ error: { code: 'invalid_request' } }, 400); }
      if (typeof expected !== 'string' || !/^[0-9a-f-]{36}$/i.test(expected) || typeof expectedAccount !== 'string' || !/^[0-9a-f-]{36}$/i.test(expectedAccount)) return json({ error: { code: 'invalid_request' } }, 400);
      if (expectedAccount !== user.learnerId) return json({ error: { code: 'identity_changed', message: '账号已变化，请重新查看后再保留。' } }, 409);
      const proof = await input.proof(cookie);
      if (!proof) return json({ error: { code: 'invalid_guest_proof', message: '游客凭证已失效，资料尚未保存。' } }, 403);
      if (proof.learnerId !== expected) return json({ error: { code: 'guest_changed', message: '游客资料已变化，请重新查看后再保留。' } }, 409);
      return json({ data: { status: await input.hold(user.id, proof) } });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'account_banned') return json({ error: { code, message: '此账号已被停用，请联系管理员。' } }, 403);
      if (code === 'guest_save_conflict') return json({ error: { code, message: '游客资料已由其他账号保留，原资料未更改。' } }, 409);
      if (code === 'invalid_guest_proof') return json({ error: { code, message: '游客凭证已失效，资料尚未保存。' } }, 403);
      return json({ error: { code: 'guest_hold_unavailable', message: '暂时无法保留游客资料，请稍后重试。' } }, 503);
    }
  };
}
