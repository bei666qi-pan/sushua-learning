import {energyErrorResponse} from '@/features/energy/server';
import {createClient} from 'redis';
import {createRedisControl} from './redis-control';
import {readJobQueueName} from '../jobs/queue-config';
export class CapacityError extends Error {
 constructor(public code='capacity_unavailable',public retryAfter=10){super(code);}
}
const makeClient=(url:string)=>createClient({url,disableOfflineQueue:true,socket:{connectTimeout:2000,reconnectStrategy:false}}).withCommandOptions({timeout:2000});
let connected:Promise<ReturnType<typeof makeClient>>|undefined;
export async function capacityRedis(){
 if(!process.env.REDIS_URL)throw new CapacityError();
 if(!connected){
  const client=makeClient(process.env.REDIS_URL);
  client.on('error',()=>{connected=undefined;});client.on('end',()=>{connected=undefined;});
  connected=client.connect().then(()=>client).catch(()=>{connected=undefined;throw new CapacityError();});
 }
 return connected!;
}
export function capacityPrefix(){return readJobQueueName(process.env);}
export async function capacityControl(){return createRedisControl(await capacityRedis(),capacityPrefix());}
export async function assertCapacityAvailable(){try{await (await capacityRedis()).ping();}catch{throw new CapacityError();}}
export async function closeCapacityRedis(){
 const current=connected;connected=undefined;
 if(current)await current.then(client=>client.close()).catch(()=>undefined);
}
export function capacityResponse(error:unknown):Response|null{
 const energy=energyErrorResponse(error);if(energy)return energy;
 const code=error instanceof Error?error.message:'';
 if(!['capacity_unavailable','capacity_user_full','capacity_site_full'].includes(code))return null;
 const seconds=error instanceof CapacityError?error.retryAfter:10;
 return Response.json({error:{code,message:code==='capacity_user_full'?'你已有任务正在处理，请完成后再试。':'当前处理任务较多，请稍后重试。',retryable:true}}, {status:code==='capacity_user_full'?429:503,headers:{'Retry-After':String(seconds),'Cache-Control':'no-store'}});
}
export function withCapacityBoundary<T extends unknown[]>(handler:(...args:T)=>Promise<Response>){
 return async(...args:T)=>{try{const response=await handler(...args);if([429,503].includes(response.status)&&!response.headers.has('retry-after'))response.headers.set('retry-after','10');return response;}catch(error){const response=capacityResponse(error);if(response)return response;throw error;}};
}
