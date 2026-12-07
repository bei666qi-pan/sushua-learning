import {capacityRedis,capacityPrefix} from './server';
/** Observability must not replace the provider's original result on Redis failure. */
export async function recordProviderRateLimit(provider:string){
 try{const redis=await capacityRedis(),key=`${capacityPrefix()}:provider-rate:${provider}:${Math.floor(Date.now()/60000)}`;await redis.multi().incr(key).expire(key,8*86400).exec();}catch{}
}
