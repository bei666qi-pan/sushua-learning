import {AsyncLocalStorage} from 'node:async_hooks';
type Context={traceId:string;preparationId?:string;jobId?:string;attempt?:number};
type Fields={durationMs:number;outcome?:'ok'|'failed';requestBytes?:number;responseBytes?:number;taskCount?:number;provider?:string;model?:string};
type Sink=(row:Record<string,unknown>)=>void;
// The worker's ESM entry and CJS-transformed handlers may load this module twice.
// Share only the process-local context carrier; each invocation keeps its own sink.
const storageKey=Symbol.for('sushua.latency.context.v1');
const registry=globalThis as typeof globalThis & {[storageKey]?:AsyncLocalStorage<Context & {sink:Sink}>};
const storage=registry[storageKey]??(registry[storageKey]=new AsyncLocalStorage<Context & {sink:Sink}>());
const sink:Sink=row=>{if(process.env.SUSHUA_LATENCY_TRACE==='1')console.info(JSON.stringify(row));};
export function withLatencyTrace<T>(context:Context,run:()=>T,output:Sink=sink):T{return storage.run({...context,sink:output},run);}
export function recordLatency(stage:string,fields:Fields){
 const context=storage.getStore();if(!context)return;
 const row:Record<string,unknown>={event:'learning.latency',version:1,traceId:context.traceId,preparationId:context.preparationId,jobId:context.jobId,attempt:context.attempt,stage,at:new Date().toISOString()};
 for(const key of ['durationMs','outcome','requestBytes','responseBytes','taskCount','provider','model'] as const)if(fields[key]!==undefined)row[key]=fields[key];
 try{context.sink(row);}catch{/* Observability must never fail a paid operation. */}
}
export async function measureLatency<T>(stage:string,run:()=>Promise<T>):Promise<T>{const start=performance.now();try{const value=await run();recordLatency(stage,{durationMs:performance.now()-start,outcome:'ok'});return value;}catch(error){recordLatency(stage,{durationMs:performance.now()-start,outcome:'failed'});throw error;}}
export function traceJobHandlers<T extends Record<string,import('../jobs/bullmq-job-worker').JobHandler>>(handlers:T):T{
 return Object.fromEntries(Object.entries(handlers).map(([type,handler])=>[type,((context)=>withLatencyTrace({traceId:context.job.resourceId??context.job.id,jobId:context.job.id,attempt:context.job.attempt},()=>measureLatency(`job.${type}`,()=>handler(context)))) as import('../jobs/bullmq-job-worker').JobHandler])) as T;
}
