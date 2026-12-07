import { capacityControl, capacityPrefix, capacityRedis } from '@/features/capacity/server';
import { createAppleChallengeGuard } from './apple-challenge';

export function nativeAppleChallengeServer() {
  const key = (hash: string) => `${capacityPrefix()}:auth:apple:${hash}`;
  return {
    guard: createAppleChallengeGuard({
      async issue(hash) {
        const result = await (await capacityRedis()).set(key(hash), '1', { EX: 300, NX: true });
        if (result !== 'OK') throw Error('apple_challenge_unavailable');
      },
      async consume(hash) {
        const result = await (await capacityRedis()).eval("if redis.call('GET',KEYS[1]) then return redis.call('DEL',KEYS[1]) else return 0 end", { keys: [key(hash)], arguments: [] });
        return result === 1;
      },
    }),
    allow: async () => (await capacityControl()).allow('apple-login-challenge', 300, 60000),
  };
}
