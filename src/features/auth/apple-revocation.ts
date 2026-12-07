type AppleToken = { value: string; type: 'refresh_token' | 'access_token' };
export type AppleRevocationResult = 'revoked' | 'rejected' | 'unknown';

/** One attempt only; an unknown response must be reconciled by the deletion workflow. */
export async function revokeAppleAuthorization(input: {
  clientId: string;
  clientSecret: string;
  token: AppleToken;
  fetch?: typeof fetch;
}): Promise<AppleRevocationResult> {
  if (!input.clientId || !input.clientSecret || !input.token.value) return 'rejected';
  const body = new URLSearchParams({ client_id: input.clientId, client_secret: input.clientSecret,
    token: input.token.value, token_type_hint: input.token.type });
  try {
    const response = await (input.fetch ?? fetch)('https://appleid.apple.com/auth/revoke', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.status === 200) return 'revoked';
    return response.status === 400 ? 'rejected' : 'unknown';
  } catch {
    return 'unknown';
  }
}
