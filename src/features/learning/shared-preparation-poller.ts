type State={state:string;resultRevision?:string;notes?:{state:string}};
/** One in-flight read for all subscribers to a document. No hidden/background work. */
export function createSharedPreparationPoller<T extends State>(read:(signal:AbortSignal)=>Promise<T>,options:{schedule?:(run:()=>void,delayMs:number)=>()=>void;visible?:()=>boolean}={}){
 const listeners=new Set<{next:(value:T)=>void;error:(error:unknown)=>void}>();
 let controller=new AbortController(),running=false,pending=false,cancel:(()=>void)|undefined,last:T|undefined,failures=0;
 const visible=options.visible??(()=>true);
 const schedule=options.schedule??((run,delayMs)=>{const timer=setTimeout(run,delayMs);return ()=>clearTimeout(timer);});
 function refresh(){
  cancel?.();cancel=undefined;
  if(!listeners.size||!visible())return;
  if(running){pending=true;return;}
  running=true;const current=controller;
  void (async()=>{let retry=false,delayMs=1000;
   try{const value=await read(current.signal);if(current.signal.aborted)return;last=value;failures=0;for(const l of listeners)l.next(value);retry=['waiting','running'].includes(value.state)||['queued','running'].includes(value.notes?.state??'');}
   catch(error){if(!current.signal.aborted){
    for(const l of listeners)l.error(error);
    const {status,retryAfter}=error&&typeof error==='object'?error as {status?:number;retryAfter?:number}:{};
    retry=typeof status!=='number'||status>=500||[408,425,429].includes(status);
    if(retry){failures=Math.min(failures+1,6);delayMs=Math.min(1000*2**(failures-1),30000);if(typeof retryAfter==='number'&&Number.isFinite(retryAfter)&&retryAfter>0)delayMs=Math.max(delayMs,Math.min(retryAfter*1000,300000));}
   }}
   finally{running=false;if(listeners.size){if(pending){pending=false;refresh();}else if(retry&&visible())cancel=schedule(refresh,delayMs);}}
  })();
 }
 return {refresh,subscribe(next:(value:T)=>void,error:(error:unknown)=>void){
  const l={next,error};listeners.add(l);if(controller.signal.aborted){controller=new AbortController();last=undefined;}
  if(last)next(last);if(listeners.size===1)refresh();
  return ()=>{listeners.delete(l);if(!listeners.size){cancel?.();cancel=undefined;controller.abort();pending=false;last=undefined;failures=0;}};
 }};
}
