export type Submission<Intent,Result>={intent:Intent;promise:Promise<Result>};

/** A requested mutation outlives its UI observer; only its reads belong to the view. */
export function createSubmissions<Intent,Result>(){
 const pending=new Map<string,Submission<Intent,Result>>();
 return {
  get:(scope:string)=>pending.get(scope),
  start(scope:string,intent:Intent,submit:(signal:AbortSignal)=>Promise<Result>){
   const existing=pending.get(scope);if(existing)return existing;
   const entry={intent,promise:Promise.resolve().then(()=>submit(AbortSignal.timeout(45000)))};
   pending.set(scope,entry);
   const remove=()=>{if(pending.get(scope)===entry)pending.delete(scope);};
   void entry.promise.then(remove,remove);
   return entry;
  },
 };
}
