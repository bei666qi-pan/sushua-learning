/** Only retry read-only initialization, never generation or consent writes. */
export async function retryInitialization<T>(read:()=>Promise<T>,signal:AbortSignal):Promise<T>{
 for(let attempt=0;;attempt++){
  signal.throwIfAborted();
  try{return await read();}
  catch(error){
   signal.throwIfAborted();
   if(attempt>=2)throw error;
   await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},500*(attempt+1));
    signal.addEventListener('abort',abort,{once:true});
   });
  }
 }
}
