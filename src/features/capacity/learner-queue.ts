import type {TenantTransaction} from '@/db/postgres/runtime';
import {capacityRedis,capacityPrefix} from './server';
import {queueEstimate,type QueueStatus,type QueueSnapshot} from './queue-status';

type Availability={onlineWorkers:number;globalLimit:number|null;paused:boolean};
let cached:{key:string;until:number;value:Promise<Availability>}|undefined;
function availability():Promise<Availability>{
 const prefix=capacityPrefix(),key=prefix+':'+(process.env.REDIS_URL??''),now=Date.now();
 if(cached?.key===key&&cached.until>now)return cached.value;
 const value=(async()=>{
  const redis=await capacityRedis();
  const [workers,meta]=await Promise.all([redis.zCount(`${prefix}:workers`,now-30000,'+inf'),redis.hmGet(`bull:${prefix}:meta`,['concurrency','paused'])]);
  const limit=Number(meta[0]);return {onlineWorkers:workers,globalLimit:Number.isInteger(limit)&&limit>0?limit:null,paused:meta[1]!==null};
 })().catch(()=>({onlineWorkers:0,globalLimit:null,paused:false}));
 cached={key,until:now+5000,value};return value;
}
export async function readLearnerQueue(tx:TenantTransaction,jobId:string):Promise<Partial<QueueStatus>>{
 const snapshot=(await tx.query<{data:QueueSnapshot|null}>('SELECT learner_queue_snapshot_v1($1) AS data',[jobId])).rows[0]?.data;
 if(!snapshot)return {};
 return {aheadPeople:snapshot.aheadPeople,aheadTasks:snapshot.aheadTasks,asOf:snapshot.asOf,estimate:queueEstimate(snapshot,await availability())};
}
