import { createHash } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { verifyQQAccessToken } from './qq-verification';

/** Tencent mobile SDK returns an opaque access token; Tencent is the identity authority. */
export function qqProvider(appId: string, verify = (token: string) => verifyQQAccessToken({ token, appId })) {
  const provider = {
    id: 'qq', name: 'QQ',
    accountSubject: ({ profile }: { profile: object }) => {
      if (!('id' in profile) || typeof profile.id !== 'string') throw Error('qq_identity_missing');
      return `${appId}:${profile.id}`;
    },
    createAuthorizationURL: async () => { throw Error('qq_native_only'); },
    validateAuthorizationCode: async () => null,
    options: { verifyIdToken: async (token: string) => { await verify(token); return true; } },
    getUserInfo: async (tokens: { idToken?: string }) => {
      if (!tokens.idToken) return null;
      const id = await verify(tokens.idToken);
      const email = `${createHash('sha256').update(`${appId}:${id}`).digest('hex')}@qq.sushua.invalid`;
      return { user: { name: 'QQ 用户', email, emailVerified: false }, data: { id } };
    },
  };
  return {
    id: 'sushua-qq',
    init: context => ({ context: { socialProviders: [provider, ...context.socialProviders] } }),
  } satisfies BetterAuthPlugin;
}
