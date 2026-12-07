import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as delay} from 'node:timers/promises';

type WaitOperation={scope:WaitContext;waiting:boolean};
type WaitContext={operations:Set<WaitOperation>;reported:boolean;pending:Promise<void>;report:(waiting:boolean)=>Promise<void>};
const key=Symbol.for('sushua.capacity.wait.v2');
const registry=globalThis as typeof globalThis&{[key]?:AsyncLocalStorage<WaitContext>};
const context=registry[key]??(registry[key]=new AsyncLocalStorage<WaitContext>());
const operationKey=Symbol.for('sushua.capacity.wait.operation.v2');
const operations=globalThis as typeof globalThis&{[operationKey]?:AsyncLocalStorage<WaitOperation|undefined>};
const currentOperation=operations[operationKey]??(operations[operationKey]=new AsyncLocalStorage<WaitOperation|undefined>());

function publish(scope:WaitContext){
 const waiting=scope.operations.size>0&&[...scope.operations].every(operation=>operation.waiting);
 if(waiting!==scope.reported){
  scope.reported=waiting;
  // Preserve transition order; an unavailable status sink must not discard AI work.
  scope.pending=scope.pending.then(()=>scope.report(waiting)).catch(()=>{});
 }
 return scope.pending;
}
/** Parallel calls share one truthful waiting state, scoped to this request/job. */
export function withCapacityWait<T>(report:WaitContext['report'],run:()=>T):T{
 return context.run({operations:new Set(),reported:false,pending:Promise.resolve(),report},run);
}

/** A provider permit proves this operation has left the capacity queue. */
export async function capacityAdmitted(){
 const operation=currentOperation.getStore();
 if(operation?.waiting){operation.waiting=false;await publish(operation.scope);}
}

/** Retry only an explicitly proven local admission failure. Never replay a sent call. */
export async function waitForCapacity<T>(run:()=>Promise<T>,isBusy:(error:unknown)=>boolean,options:{signal?:AbortSignal;timeoutMs?:number;pollMs?:number}={}):Promise<T>{
 const deadline=Date.now()+(options.timeoutMs??300000),scope=context.getStore();
 const operation=scope?{scope,waiting:false}:undefined;
 if(operation){operation.scope.operations.add(operation);await publish(operation.scope);}
 return currentOperation.run(operation,async()=>{
 let attempt=0;
 try{
  for(;;){
   options.signal?.throwIfAborted();
   try{return await run();}catch(error){
    options.signal?.throwIfAborted();
    if(!isBusy(error)||Date.now()>=deadline)throw error;
    if(operation&&!operation.waiting){operation.waiting=true;await publish(operation.scope);}
    const remaining=deadline-Date.now();
    const pause=Math.min(remaining,(options.pollMs??1000)*Math.min(10,2**Math.min(4,attempt++))*(1+Math.random()*.5));
    if(pause>0)await delay(Math.ceil(pause),undefined,{signal:options.signal});
    if(pause>=remaining||Date.now()>=deadline)throw error;
   }
  }
 }finally{
  if(operation){operation.scope.operations.delete(operation);await publish(operation.scope);}
 }
 });
}
