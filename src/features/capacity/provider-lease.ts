import {setTimeout as delay} from 'node:timers/promises';
import {capacityControl,CapacityError} from './server';

export function resolveProviderConcurrency(value:string|undefined){
  const configured=Number(value??2);
  if(!Number.isInteger(configured)||configured<1||configured>100)throw new CapacityError();
  return configured;
}

/** Cheap preflight before creating budget reservations; acquire still enforces the race. */
export async function assertProviderCapacity(provider:string){
 const control=await capacityControl(),name='provider:'+provider;
 if(await control.cooldown(name)>0||!await control.available(name,resolveProviderConcurrency(process.env.AI_PROVIDER_CONCURRENCY)))throw new CapacityError('capacity_site_full');
}

export async function acquireProviderPermit(provider:string,parentSignal?:AbortSignal|null,timeoutMs=300000,waitMs=10000){
 return acquirePermit('provider:'+provider,resolveProviderConcurrency(process.env.AI_PROVIDER_CONCURRENCY),parentSignal,timeoutMs,waitMs,true);
}

/** Local media processes have a separate fleet-wide budget, held until child close. */
export async function acquireMediaPermit(parentSignal?:AbortSignal|null,timeoutMs=300000){
 return acquirePermit('resource:media-process',resolveProviderConcurrency(process.env.MEDIA_PROCESS_CONCURRENCY??'1'),parentSignal,timeoutMs,10000,false);
}

async function acquirePermit(name:string,configured:number,parentSignal:AbortSignal|null|undefined,timeoutMs:number,waitMs:number,releaseOnAbort:boolean){
  parentSignal?.throwIfAborted();
  const control=await capacityControl();
  const ttl=30000;
  if(await control.cooldown(name)>0)throw new CapacityError('capacity_site_full');
  const abort=new AbortController();
  const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(timeoutMs),...(parentSignal?[parentSignal]:[])]);
  let token:string|null=null;
  const deadline=Date.now()+waitMs;
  try{while(!(token=await control.acquire(name,configured,ttl))){if(Date.now()>=deadline)throw new CapacityError('capacity_site_full');await delay(100+Math.random()*100,undefined,{signal});}}catch(error){if(error instanceof CapacityError||signal.aborted)throw error;throw new CapacityError();}
  const owned=token;
  // A cancelled acquisition must not leave its newly acquired slot held to TTL.
  if(signal.aborted){await control.release(name,owned).catch(()=>{});signal.throwIfAborted();}
  let released=false,renewing=false;
  const release=async()=>{if(released)return;released=true;clearInterval(timer);signal.removeEventListener('abort',onAbort);await control.release(name,owned).catch(()=>{});};
  const onAbort=()=>{if(releaseOnAbort)void release();};
  const timer=setInterval(()=>{if(renewing||released)return;renewing=true;void control.renew(name,owned,ttl).then(ok=>{if(!ok)abort.abort(new CapacityError());}).catch(()=>abort.abort(new CapacityError())).finally(()=>{renewing=false;});},5000);
  timer.unref();signal.addEventListener('abort',onAbort,{once:true});
  return {signal,release};
}
