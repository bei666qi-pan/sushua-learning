import {randomUUID,createHash} from 'node:crypto';
type RedisEval={eval(script:string,options:{keys:string[];arguments:string[]}):Promise<unknown>};
const clock="local t=redis.call('TIME'); local now=t[1]*1000+math.floor(t[2]/1000); ";
/** Redis time and atomic scripts keep all processes on one admission clock. */
export function createRedisControl(redis:RedisEval,prefix:string){
 const key=(name:string)=>`${prefix}:capacity:${createHash('sha256').update(name).digest('hex')}`;
 return {
  async cooldown(name:string,milliseconds=0){
   return Number(await redis.eval(clock+`local until_ms=tonumber(redis.call('GET',KEYS[1]) or '0'); if tonumber(ARGV[1])>0 then until_ms=math.max(until_ms,now+tonumber(ARGV[1])); redis.call('SET',KEYS[1],until_ms,'PX',until_ms-now); end; return math.max(0,until_ms-now)`,{keys:[key('cooldown:'+name)],arguments:[String(Math.max(0,Math.min(3600000,milliseconds)))]}));
  },
  async available(name:string,limit:number){
   return await redis.eval(clock+`return redis.call('ZCOUNT',KEYS[1],'('..now,'+inf')<tonumber(ARGV[1]) and 1 or 0`,{keys:[key('lease:'+name)],arguments:[String(limit)]})===1;
  },
  async allow(name:string,limit:number,windowMs:number){
   const n=await redis.eval(clock+`redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-ARGV[2]); if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end; redis.call('ZADD',KEYS[1],now,ARGV[3]); redis.call('PEXPIRE',KEYS[1],ARGV[2]); return 1`,{keys:[key('rate:'+name)],arguments:[String(limit),String(windowMs),randomUUID()]});
   return n===1;
  },
  async acquire(name:string,limit:number,ttlMs:number){
   const token=randomUUID();
   const n=await redis.eval(clock+`redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now); if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end; redis.call('ZADD',KEYS[1],now+ARGV[2],ARGV[3]); redis.call('PEXPIRE',KEYS[1],ARGV[2]); return 1`,{keys:[key('lease:'+name)],arguments:[String(limit),String(ttlMs),token]});
   return n===1?token:null;
  },
  async renew(name:string,token:string,ttlMs:number){
   return await redis.eval(clock+`local score=redis.call('ZSCORE',KEYS[1],ARGV[1]); if not score or tonumber(score)<=now then return 0 end; redis.call('ZADD',KEYS[1],now+ARGV[2],ARGV[1]); redis.call('PEXPIRE',KEYS[1],ARGV[2]); return 1`,{keys:[key('lease:'+name)],arguments:[token,String(ttlMs)]})===1;
  },
  async release(name:string,token:string){await redis.eval("return redis.call('ZREM',KEYS[1],ARGV[1])",{keys:[key('lease:'+name)],arguments:[token]});},
 };
}
