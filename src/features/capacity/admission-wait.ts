import {retryDelayMs} from './retry';

export function capacityAdmissionError(error:unknown):error is Error&{retryAfter?:number}{
 const value=error as {code?:string;status?:number};
 return error instanceof Error&&[429,503].includes(value.status??0)&&['capacity_user_full','capacity_site_full'].includes(value.code??'');
}
function pause(ms:number,signal?:AbortSignal){
 return new Promise<void>((resolve,reject)=>{
  signal?.throwIfAborted();
  const abort=()=>{clearTimeout(timer);reject(signal?.reason??new DOMException('Cancelled','AbortError'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);
  signal?.addEventListener('abort',abort,{once:true});
 });
}
/** Only explicit capacity rejection authorizes another idempotent admission attempt. */
export async function waitForAdmission<T>(run:()=>Promise<T>,options:{signal?:AbortSignal;onWait:(waiting:boolean)=>void;timeoutMs?:number;wait?:(ms:number,signal?:AbortSignal)=>Promise<void>}):Promise<T>{
 const deadline=Date.now()+(options.timeoutMs??15*60*1000);let waiting=false,attempt=0;
 try{for(;;){
  options.signal?.throwIfAborted();
  if(waiting){waiting=false;options.onWait(false);}
  try{return await run();}catch(error){
   if(!capacityAdmissionError(error)||Date.now()>=deadline)throw error;
   if(!waiting){waiting=true;options.onWait(true);}
   const ms=Math.min(deadline-Date.now(),retryDelayMs(++attempt,(error.retryAfter??10)*1000));
   await (options.wait??pause)(ms,options.signal);
   options.signal?.throwIfAborted();
   if(Date.now()>=deadline)throw error;
  }
 }}finally{if(waiting)options.onWait(false);}
}
