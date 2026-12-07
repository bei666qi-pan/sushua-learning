import { createHash, randomBytes } from 'node:crypto';

type ChallengeStore = {
  issue(hash: string): Promise<void>;
  consume(hash: string): Promise<boolean>;
};

/** A challenge is bound to Apple's signed nonce and can be consumed only once. */
export function createAppleChallengeGuard(store: ChallengeStore) {
  const hash = (nonce: string) => createHash('sha256').update(nonce).digest('hex');
  return {
    async issue() {
      const nonce = randomBytes(32).toString('base64url');
      await store.issue(hash(nonce));
      return nonce;
    },
    async consume(nonce: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(nonce)) return false;
      return store.consume(hash(nonce));
    },
  };
}
