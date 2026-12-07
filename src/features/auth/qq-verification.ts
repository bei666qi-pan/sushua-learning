/** Resolve the QQ identity from Tencent, never from a client-provided OpenID. */
export async function verifyQQAccessToken(input: { token: string; appId: string; fetcher?: typeof fetch }): Promise<string> {
  if (!/^[0-9]{1,32}$/.test(input.appId) || !/^[A-Za-z0-9_-]{1,2048}$/.test(input.token)) throw Error('qq_verification_failed');
  const url = new URL('https://graph.qq.com/oauth2.0/me');
  url.searchParams.set('access_token', input.token);
  try {
    const response = await (input.fetcher ?? fetch)(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok || !response.body) throw Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 8192) { await reader.cancel(); throw Error(); }
      chunks.push(part.value);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    const wrapper = /^callback\s*\(\s*({[\s\S]*})\s*\)\s*;?$/.exec(text);
    const value: unknown = JSON.parse(wrapper?.[1] ?? text);
    if (!value || typeof value !== 'object' || !('client_id' in value) || !('openid' in value) ||
        value.client_id !== input.appId || typeof value.openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.openid)) throw Error();
    return value.openid;
  } catch {
    // Provider errors may contain request URLs, which contain the token.
    throw Error('qq_verification_failed');
  }
}
