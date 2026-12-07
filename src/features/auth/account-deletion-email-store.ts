import {createHmac} from 'node:crypto';
import {capacityPrefix, capacityRedis} from '@/features/capacity/server';
import {deletionEmailDigest} from './account-deletion-email';

type Identity = {userId: string; sessionId: string};

export function deletionEmailStore(secret: string) {
  const key = (identity: Identity) => `${capacityPrefix()}:deletion-email:${createHmac('sha256', secret).update(JSON.stringify([identity.userId, identity.sessionId])).digest('hex')}`;
  return {
    async store(identity: Identity, email: string, code: string) {
      await (await capacityRedis()).set(key(identity), deletionEmailDigest(secret, identity, email, code), {EX: 300});
    },
    async consume(identity: Identity, email: string, code: string) {
      const result = await (await capacityRedis()).eval(
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",
        {keys: [key(identity)], arguments: [deletionEmailDigest(secret, identity, email, code)]},
      );
      return result === 1;
    },
  };
}
