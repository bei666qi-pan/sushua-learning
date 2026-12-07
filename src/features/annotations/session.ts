import {localizedFetch as fetch} from '@/i18n/browser';
import {applyOperation,emptyDocument,scopeKey,type AnnotationDocument,type AnnotationOperation,type AnnotationScope} from './model';
export type AnnotationPersistence={load(key:string):Promise<{document:AnnotationDocument;pending:AnnotationOperation[]}>;cache(key:string,document:AnnotationDocument):Promise<void>;append(key:string,op:AnnotationOperation):Promise<void>;ack(key:string,ids:string[]):Promise<void>};
export type SyncStatus='loading'|'synced'|'saving'|'offline'|'failed'|'identity-changed';
export type AnnotationSnapshot={document:AnnotationDocument;status:SyncStatus;ready:boolean;error:string};
export function createAnnotationSession(input:{learnerId:string;scope:AnnotationScope;persistence:AnnotationPersistence;transport:typeof fetch;ownerKey?:string;beforeSync?:()=>Promise<void>}){
 const key=`${input.learnerId}:${scopeKey(input.scope)}`,listeners=new Set<()=>void>();
 let base=emptyDocument(),pending:AnnotationOperation[]=[],snapshot:AnnotationSnapshot={document:base,status:'loading',ready:false,error:''},loaded=false,blocked=false,disposed=false;
 let working:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined,editing:Promise<void>=Promise.resolve(),editingCount=0,request:AbortController|undefined;
 function publish(status:SyncStatus,error=''){snapshot={document:pending.reduce(applyOperation,base),status,ready:loaded,error};listeners.forEach(fn=>fn());}
 const headers=()=>({'content-type':'application/json','x-expected-learner-id':input.learnerId,...(input.ownerKey?{'x-owner-key':input.ownerKey}:{})});
 async function send(url:string,init:RequestInit={}){
  const response=await input.transport(url,{...init,credentials:'same-origin',headers:headers(),signal:request?.signal});const body=await response.json();
  if(body.error?.code==='learner_changed'||body.meta?.learnerId&&body.meta.learnerId!==input.learnerId){blocked=true;throw Error('learner_changed');}
  if(!response.ok)throw Error(body.error?.code??'annotation_failed');return body.data;
 }
 async function load(){const saved=await input.persistence.load(key);base=saved.document;pending=saved.pending;loaded=true;}
 function failed(e:unknown){const code=e instanceof Error?e.message:'';if(code==='learner_changed'||(e as {code?:string}|null)?.code==='learner_changed')blocked=true;publish(blocked?'identity-changed':code==='offline'||['offline','request_timeout'].includes((e as {code?:string}|null)?.code??'')||e instanceof TypeError?'offline':'failed',code);}
 async function run(write:boolean){
  if(blocked||disposed)return;if(working){await working;if(write&&pending.length&&!blocked&&!disposed)return run(true);return;}
  request=new AbortController();
  working=(async()=>{try{
   // Load the durable local paper even when its parent metadata cannot sync.
   // Reload after the erasure/ownership fence before sending anything online.
   await editing;await load();publish(pending.length?'saving':'loading');
   await input.beforeSync?.();if(disposed)return;await editing;await load();publish(pending.length?'saving':'loading');
   // Reads serialize with writes, so an old response cannot overwrite a newer acknowledgement.
   if(write&&pending.length){
    while(pending.length){const batch:AnnotationOperation[]=[];let bytes=0;for(const op of pending.slice(0,20)){const size=JSON.stringify(op).length;if(batch.length&&bytes+size>750_000)break;batch.push(op);bytes+=size;}const data=await send('/api/v1/annotations/operations:batch',{method:'POST',body:JSON.stringify({scope:input.scope,operations:batch})});
     if(!data.document||!Array.isArray(data.acknowledged)||batch.some(op=>!data.acknowledged.includes(op.id)))throw Error('invalid_annotation_ack');
     if(disposed)return;
     await input.persistence.cache(key,data.document);await input.persistence.ack(key,batch.map(op=>op.id));await load();
    }
   }else{
    const data=await send('/api/v1/annotations?scope='+encodeURIComponent(JSON.stringify(input.scope))+(base.revision?`&since=${base.revision}`:''));
    if(disposed)return;
    let next:AnnotationDocument;
    if(data.document)next=data.document;
    else if(Number.isSafeInteger(data.revision)&&data.revision>=base.revision&&Array.isArray(data.operations))next={...data.operations.reduce((d:AnnotationDocument,row:{operation:AnnotationOperation})=>applyOperation(d,row.operation),base),revision:data.revision,initialized:data.initialized};
    else throw Error('invalid_annotation_ack');
    await input.persistence.cache(key,next);await load();
   }
   publish(pending.length?'saving':'synced');
  }catch(e){if(!disposed)failed(e);}finally{working=undefined;request=undefined;}})();await working;
 }
 const api={
  snapshot:()=>snapshot,
  subscribe(fn:()=>void){listeners.add(fn);return()=>{listeners.delete(fn);};},
  refresh:()=>run(false),sync:()=>run(true),
  isIdle:()=>loaded&&listeners.size===0&&!working&&editingCount===0,
  enqueue(op:AnnotationOperation){
   editingCount++;
   const work=editing.catch(()=>{}).then(async()=>{if(blocked)throw Error('learner_changed');try{if(!loaded)await load();applyOperation(pending.reduce(applyOperation,base),op);await input.persistence.append(key,op);await load();publish('saving');clearTimeout(timer);timer=setTimeout(()=>{void run(true);},800);}catch(e){failed(e);throw e;}}).finally(()=>{editingCount--;});editing=work;return work;
  },
  dispose(){disposed=true;request?.abort();clearTimeout(timer);listeners.clear();},
 };
 return api;
}
