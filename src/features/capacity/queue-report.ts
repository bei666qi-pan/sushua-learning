import {capacityRedis,capacityPrefix} from './server';
import {nextAlert,queueConditions} from './alerts';
export type QueueData={window:string;type:string;waiting:number;delayed:number;oldestWaitSeconds:number|null;recentSamples:number;recentFailureRate:number|null;asOf:string};
export async function queueRuntime(data:QueueData){
 try{
  const redis=await capacityRedis(),prefix=capacityPrefix(),now=Date.now();
  await redis.zRemRangeByScore(`${prefix}:workers`,0,now-86400000);
  const [heartbeats,globalLimit]=await Promise.all([redis.zRangeWithScores(`${prefix}:workers`,0,-1),redis.hGet(`bull:${prefix}:meta`,'concurrency')]);
  const workers=heartbeats.map(h=>({id:h.value,lastSeen:new Date(h.score).toISOString(),online:now-h.score<=30000}));
  const conditions=queueConditions(data,workers.filter(w=>w.online).length);
  const alerts=await Promise.all(Object.entries(conditions).map(async([code,condition])=>{
   const key=`${prefix}:alert:${data.type||'all'}:${code}`;
   const since=Number(await redis.eval("if ARGV[1]=='0' then redis.call('DEL',KEYS[1]);return -1 end; redis.call('SET',KEYS[1],ARGV[2],'NX');redis.call('EXPIRE',KEYS[1],120);return redis.call('GET',KEYS[1])",{keys:[key],arguments:[condition?'1':'0',String(now)]}));
   return {code,...nextAlert(since<0?null:{since,active:false},condition,now)};
  }));
  const minutes=data.window==='7d'?10080:data.window==='24h'?1440:60;
  const providers=await Promise.all(['mimo','minimax','volcano','deepseek','baidu-ocr'].map(async provider=>{
   const keys=Array.from({length:minutes},(_,i)=>`${prefix}:provider-rate:${provider}:${Math.floor(now/60000)-i}`);
   // Bounded chunks keep one report from monopolizing Redis.
   let count=0;for(let i=0;i<keys.length;i+=500){const values=await redis.mGet(keys.slice(i,i+500));count+=values.reduce<number>((sum,v)=>sum+Number(v??0),0);}
   return {provider,count};
  }));
  return {state:'ready',workers,globalLimit:globalLimit?Number(globalLimit):null,alerts,providers,providerScope:'all_tasks',asOf:new Date(now).toISOString()};
 }catch{return {state:'unavailable',workers:null,globalLimit:null,alerts:null,providers:null,asOf:new Date().toISOString()};}
}
