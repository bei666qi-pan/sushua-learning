type Proof = { learnerId: string; tokenHash: string };
type Preview = { guestId: string; expiresAt: Date; courseCount: number; courses: Array<{ id: string; title: string }>; annotationCount: number };
type Dependencies = {
  enabled: boolean;
  readUser(request: Request): Promise<{ id: string } | null>;
  proof(cookie: string): Promise<Proof | undefined>;
  preview(proof: Proof): Promise<Preview | undefined>;
};

export function createGuestPreviewHandler(input: Dependencies) {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store', vary: 'Cookie' } });
  return async (request: Request) => {
    if (!input.enabled) return json({ error: { code: 'not_found' } }, 404);
    if (request.method !== 'GET') return json({ error: { code: 'method_not_allowed' } }, 405);
    try {
      if (!await input.readUser(request)) return json({ error: { code: 'authentication_required' } }, 401);
      const cookie = (request.headers.get('cookie') ?? '').split(';').map(s => s.trim())
        .find(s => s.startsWith('sushua.guest='))?.slice('sushua.guest='.length);
      if (!cookie) return json({ data: null });
      const proof = await input.proof(cookie);
      if (!proof) return json({ data: null });
      const preview = await input.preview(proof);
      return json({ data: preview ?? null });
    } catch (error) {
      if (error instanceof Error && error.message === 'account_banned') return json({ error: { code: 'account_banned', message: '此账号已被停用，请联系管理员。' } }, 403);
      return json({ error: { code: 'guest_preview_unavailable', message: '暂时无法读取游客资料，请稍后重试。' } }, 503);
    }
  };
}
