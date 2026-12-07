import {execFile,type ExecFileOptions} from 'node:child_process';
import pLimit from 'p-limit';
import {acquireMediaPermit} from '../capacity/provider-lease';
import {waitForCapacity} from '../capacity/wait';

type Options={timeout:number;signal?:AbortSignal;maxBuffer?:number};
type Result={stdout:string;stderr:string};
type Execute=(binary:string,args:string[],options:Options)=>Promise<Result>;

const execute:Execute=(binary,args,options)=>new Promise((resolve,reject)=>{
 // execFile's callback fires after close. AbortError can fire earlier, so settle on close.
 let error:Error|null=null,output:Result={stdout:'',stderr:''};
 const child=execFile(binary,args,{...options,encoding:'utf8',killSignal:'SIGKILL'} as ExecFileOptions,(err,stdout,stderr)=>{error=err;output={stdout:String(stdout),stderr:String(stderr)};});
 child.on('error',err=>{error=err;});
 child.on('close',()=>error?reject(error):resolve(output));
});

export function createMediaProcessRunner(options:{concurrency:number;execute?:Execute;permit?:typeof acquireMediaPermit}){
 const limit=pLimit(options.concurrency);
 return async(binary:string,args:string[],input:Options):Promise<Result>=>{
  input.signal?.throwIfAborted();
  let started=false;
  const pending=limit(async()=>{
   input.signal?.throwIfAborted();
   started=true;
   const permit=options.permit?await options.permit(input.signal,input.timeout+30000):undefined;
   const signal=permit?.signal??input.signal;
   try{
    signal?.throwIfAborted();
    const bounded=binary==='ffprobe'?args:['-threads','1','-filter_threads','1','-filter_complex_threads','1',...args.slice(0,-1),'-threads','1',...args.slice(-1)];
    return await (options.execute??execute)(binary,bounded,{...input,signal});
   }finally{await permit?.release();}
  });
  // Cancellation while waiting must return immediately; the queued callback checks it again.
  if(!input.signal)return pending;
  const signal=input.signal;
  return new Promise<Result>((resolve,reject)=>{
   const abort=()=>{if(!started)reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted)abort();
   void pending.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
 };
}

const permit:typeof acquireMediaPermit=(signal,timeout)=>waitForCapacity(()=>acquireMediaPermit(signal,timeout),error=>error instanceof Error&&error.message==='capacity_site_full',{signal:signal??undefined,timeoutMs:120000,pollMs:100});
export const runMediaProcess=createMediaProcessRunner({concurrency:1,permit:process.env.REDIS_URL?permit:undefined});
