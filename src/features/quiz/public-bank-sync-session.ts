import {validId} from '@/features/continuity/model';
import type {Question} from '@/lib/types';
import {parseSharedBankProgress,type SharedBankProgress} from './public-bank-sync-model';

type Scope={origin:string;learnerId:string;slug:string};
type Storage={getItem(key:string):string|null;setItem(key:string,value:string):void};
type Entry={bankId:number;sourceRevision:string;snapshot:SharedBankProgress;revision:number;mutationId:string};
type Remote={learnerId:string;bankId:number;sourceRevision:string;clearId:string|null;entry:Entry|null;sourceChanged:boolean};
type Frozen={bankId:number;sourceRevision:string;clearId:string|null;revision:number;mutationId:string;snapshot:SharedBankProgress};
type Local={version:1;scope:Scope;bankId:number;sourceRevision:string;clearId:string|null;revision:number;base:SharedBankProgress|null;working:SharedBankProgress;pending?:Frozen;conflict?:Entry;blocked?:'source_changed'|'data_cleared';recoveries:SharedBankProgress[]};
type Transport=(url:string,init:RequestInit)=>Promise<Response>;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const revision=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0&&Number(v)<2147483647;
const source=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const clear=(v:unknown):v is string|null=>v===null||validId(v);
const canonical=(v:unknown):string=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:object(v)?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`:JSON.stringify(v);
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
const meaningfulDifference=(a:SharedBankProgress,b:SharedBankProgress)=>a.roundId!==b.roundId||!equal(a.answers,b.answers)||!equal(a.drafts??{},b.drafts??{});

export function publicBankSyncKey(scope:Scope){return `sushua:public-bank-sync:v1:${encodeURIComponent(scope.origin)}:${scope.learnerId}:${encodeURIComponent(scope.slug)}`;}
function validScope(scope:Scope){
 try{const url=new URL(scope.origin);return url.origin===scope.origin&&!url.username&&!url.password&&(['https:'].includes(url.protocol)||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))&&validId(scope.learnerId)&&!!scope.slug&&scope.slug.length<=200;}catch{return false;}
}
function readEntry(raw:unknown,questions:Question[]):Entry{
 if(!object(raw)||!Number.isSafeInteger(raw.bankId)||Number(raw.bankId)<=0||!source(raw.sourceRevision)||!revision(raw.revision)||raw.revision===0||!validId(raw.mutationId))throw Error('invalid_bank_receipt');
 return {bankId:Number(raw.bankId),sourceRevision:raw.sourceRevision,snapshot:parseSharedBankProgress(raw.snapshot,questions),revision:raw.revision,mutationId:raw.mutationId};
}
function readRemote(raw:unknown,scope:Scope,questions:Question[]):Remote{
 if(!object(raw)||raw.learnerId!==scope.learnerId||!Number.isSafeInteger(raw.bankId)||Number(raw.bankId)<=0||!source(raw.sourceRevision)||!clear(raw.clearId)||typeof raw.sourceChanged!=='boolean')throw Error('invalid_bank_receipt');
 if(raw.sourceChanged)throw Error('bank_source_changed');
 const entry=raw.entry===null?null:readEntry(raw.entry,questions);
 if(entry&&(entry.bankId!==raw.bankId||entry.sourceRevision!==raw.sourceRevision))throw Error('invalid_bank_receipt');
 return {learnerId:scope.learnerId,bankId:Number(raw.bankId),sourceRevision:raw.sourceRevision,clearId:raw.clearId,entry,sourceChanged:false};
}

/** Caller holds the existing practice Web Lock for this scope for the session lifetime. */
export function createPublicBankSyncSession(input:{scope:Scope;questions:Question[];storage:Storage;currentLearner:()=>string|undefined;transport:Transport;newID:()=>string}){
 const scope={...input.scope};if(!validScope(scope))throw Error('invalid_bank_scope');
 const key=publicBankSyncKey(scope),url=`/api/v1/public-banks/${encodeURIComponent(scope.slug)}/progress`;
 let state:Local|undefined,flushing:Promise<void>|undefined,opening:Promise<Local>|undefined,disposed=false;
 const ensureOwner=()=>{if(disposed||input.currentLearner()!==scope.learnerId)throw Error('learner_changed');};
 const parse=(snapshot:unknown)=>parseSharedBankProgress(snapshot,input.questions);
 function persist(next:Local){input.storage.setItem(key,JSON.stringify(next));state=next;}
 function archive(current:Local,snapshot:SharedBankProgress|null){if(snapshot&&!current.recoveries.some(item=>equal(item,snapshot)))current.recoveries.push(structuredClone(snapshot));}
 function existing():Local|undefined{
  const raw=input.storage.getItem(key);if(raw===null)return undefined;
  let value:unknown;try{value=JSON.parse(raw);}catch{throw Error('invalid_bank_local_state');}
  if(!object(value)||Object.keys(value).some(k=>!['version','scope','bankId','sourceRevision','clearId','revision','base','working','pending','conflict','blocked','recoveries'].includes(k))||value.version!==1||!object(value.scope)||!equal(value.scope,scope)||!Number.isSafeInteger(value.bankId)||Number(value.bankId)<=0||!source(value.sourceRevision)||!clear(value.clearId)||!revision(value.revision)||!Array.isArray(value.recoveries)||value.blocked!==undefined&&!['source_changed','data_cleared'].includes(String(value.blocked)))throw Error('invalid_bank_local_state');
  const base=value.base===null?null:parse(value.base),working=parse(value.working),recoveries=value.recoveries.map(parse);
  if((value.revision===0)!==(base===null))throw Error('invalid_bank_local_state');
  let pending:Frozen|undefined;
  if(value.pending!==undefined){const p=value.pending;if(!object(p)||Object.keys(p).some(k=>!['bankId','sourceRevision','clearId','revision','mutationId','snapshot'].includes(k))||p.bankId!==value.bankId||p.sourceRevision!==value.sourceRevision||p.clearId!==value.clearId||!revision(p.revision)||p.revision!==value.revision||!validId(p.mutationId))throw Error('invalid_bank_local_state');pending={bankId:Number(p.bankId),sourceRevision:String(p.sourceRevision),clearId:p.clearId as string|null,revision:p.revision,mutationId:p.mutationId,snapshot:parse(p.snapshot)};}
  const conflict=value.conflict===undefined?undefined:readEntry(value.conflict,input.questions);
  if(conflict&&(conflict.revision<=value.revision||conflict.bankId!==value.bankId||conflict.sourceRevision!==value.sourceRevision)||value.blocked&&conflict)throw Error('invalid_bank_local_state');
  return {version:1,scope,bankId:Number(value.bankId),sourceRevision:value.sourceRevision,clearId:value.clearId,revision:value.revision,base,working,...(pending?{pending}:{}),...(conflict?{conflict}:{}),...(value.blocked?{blocked:value.blocked as Local['blocked']}:{ }),recoveries};
 }
 async function request(method:'GET'|'POST',body?:Frozen):Promise<unknown>{
  ensureOwner();const response=await input.transport(url,{method,credentials:'same-origin',cache:'no-store',headers:{'x-expected-learner-id':scope.learnerId,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  let data:unknown;try{data=await response.json();}catch{throw Error('invalid_bank_receipt');}
  ensureOwner();if(!response.ok){const code=object(data)&&object(data.error)&&typeof data.error.code==='string'?data.error.code:'bank_sync_unavailable';throw Error(code);}
  if(!object(data)||!object(data.data))throw Error('invalid_bank_receipt');return data.data;
 }
 return {
  key,
  snapshot(){return state?structuredClone(state):undefined;},
  open(initial:SharedBankProgress,choice:'local'|'remote'):Promise<Local>{
   if(opening)return opening;
   opening=(async()=>{
    ensureOwner();const saved=existing();if(saved){state=saved;return structuredClone(saved);}
    const local=parse(initial),remote=readRemote(await request('GET'),scope,input.questions);
    if(choice==='remote'&&!remote.entry)throw Error('bank_remote_missing');
    const selected=choice==='remote'&&remote.entry?remote.entry.snapshot:local;
    const next:Local={version:1,scope,bankId:remote.bankId,sourceRevision:remote.sourceRevision,clearId:remote.clearId,revision:remote.entry?.revision??0,base:remote.entry?.snapshot??null,working:selected,recoveries:[]};
    if(remote.entry&&!equal(local,remote.entry.snapshot))archive(next,choice==='remote'?local:remote.entry.snapshot);
    persist(next);return structuredClone(next);
   })().finally(()=>{opening=undefined;});return opening;
  },
  async refresh(){
   ensureOwner();if(!state||state.pending||state.conflict||state.blocked)throw Error('bank_sync_blocked');
   let remote:Remote;
   try{remote=readRemote(await request('GET'),scope,input.questions);}
   catch(error){if(state&&error instanceof Error&&error.message==='bank_source_changed')persist({...state,blocked:'source_changed'});throw error;}
   ensureOwner();if(!state||state.pending||state.conflict||state.blocked)throw Error('bank_sync_blocked');
   if(remote.clearId!==state.clearId||remote.bankId!==state.bankId||remote.sourceRevision!==state.sourceRevision){
    persist({...state,blocked:remote.clearId!==state.clearId?'data_cleared':'source_changed'});throw Error('bank_sync_blocked');
   }
   const entry=remote.entry;
   if(!entry){if(state.revision!==0)throw Error('invalid_bank_receipt');return structuredClone(state);}
   if(entry.revision<state.revision||entry.revision===state.revision&&!equal(entry.snapshot,state.base))throw Error('invalid_bank_receipt');
    if(entry.revision>state.revision){
    const next:Local={...state,recoveries:[...state.recoveries]};
    if(state.base&&equal(state.working,state.base)){if(meaningfulDifference(state.working,entry.snapshot))archive(next,state.working);next.revision=entry.revision;next.base=entry.snapshot;next.working=entry.snapshot;}
    else next.conflict=entry;
    persist(next);
   }
   return structuredClone(state);
  },
  stage(snapshot:SharedBankProgress){ensureOwner();if(!state||state.conflict||state.blocked)throw Error('bank_sync_blocked');const next={...state,working:parse(snapshot),recoveries:[...state.recoveries]};persist(next);return structuredClone(next);},
  flush():Promise<void>{
   if(flushing)return flushing;
   flushing=(async()=>{
    ensureOwner();if(!state||state.conflict||state.blocked)throw Error('bank_sync_blocked');
    if(!state.pending){if(state.base&&equal(state.base,state.working))return;const id=input.newID();if(!validId(id))throw Error('invalid_bank_mutation');const pending:Frozen={bankId:state.bankId,sourceRevision:state.sourceRevision,clearId:state.clearId,revision:state.revision,mutationId:id,snapshot:structuredClone(state.working)};persist({...state,pending});}
    const frozen=structuredClone(state.pending!);let raw:unknown;
    try{raw=await request('POST',frozen);}catch(error){
     if(state?.pending?.mutationId===frozen.mutationId&&error instanceof Error&&['data_cleared','source_changed'].includes(error.message))persist({...state,blocked:error.message==='data_cleared'?'data_cleared':'source_changed'});
     throw error;
    }
    ensureOwner();if(!state||state.pending?.mutationId!==frozen.mutationId||!object(raw)||raw.learnerId!==scope.learnerId||!source(raw.sourceRevision)||!clear(raw.clearId))throw Error('invalid_bank_receipt');
    if(raw.clearId!==frozen.clearId||raw.sourceRevision!==frozen.sourceRevision){persist({...state,blocked:raw.clearId!==frozen.clearId?'data_cleared':'source_changed'});throw Error('bank_sync_blocked');}
    if(raw.status==='source_changed'){persist({...state,blocked:'source_changed'});return;}
    const entry=raw.entry===null?null:readEntry(raw.entry,input.questions);
    if(!entry||entry.bankId!==frozen.bankId||entry.sourceRevision!==frozen.sourceRevision)throw Error('invalid_bank_receipt');
    if(raw.status==='confirmed'){
     if(raw.savedRevision!==frozen.revision+1||entry.revision<Number(raw.savedRevision)||entry.revision===raw.savedRevision&&!equal(entry.snapshot,frozen.snapshot))throw Error('invalid_bank_receipt');
     const next:Local={...state,revision:Number(raw.savedRevision),base:frozen.snapshot,recoveries:[...state.recoveries]};delete next.pending;
     if(entry.revision>Number(raw.savedRevision)){
      if(equal(next.working,frozen.snapshot)){if(meaningfulDifference(next.working,entry.snapshot))archive(next,next.working);next.revision=entry.revision;next.base=entry.snapshot;next.working=entry.snapshot;}
      else next.conflict=entry;
     }
     persist(next);return;
    }
    if(raw.status==='conflict'){
     if(entry.revision<=frozen.revision)throw Error('invalid_bank_receipt');
     const next:Local={...state,recoveries:[...state.recoveries],conflict:entry};if(!equal(frozen.snapshot,next.working))archive(next,frozen.snapshot);delete next.pending;persist(next);return;
    }
    throw Error('invalid_bank_receipt');
   })().finally(()=>{flushing=undefined;});return flushing;
  },
  resolve(choice:'local'|'remote'){
   ensureOwner();if(!state?.conflict||state.pending||state.blocked)throw Error('bank_sync_blocked');
   const entry=state.conflict,next:Local={...state,revision:entry.revision,base:entry.snapshot,recoveries:[...state.recoveries]};delete next.conflict;
   if(choice==='remote'){archive(next,next.working);next.working=entry.snapshot;}else archive(next,entry.snapshot);
   persist(next);return structuredClone(next);
  },
  dispose(){disposed=true;},
 };
}
