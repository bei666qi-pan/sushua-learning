import {applyTermCorrections,correctionBatches,correctionFingerprint,CORRECTION_SCHEMA,CORRECTION_SYSTEM,type CorrectionResult,type TranscriptEvidence,type TranscriptSegment} from './transcript-correction';

export type CorrectionReceipt={reply:string;provider:string;model:string;usage?:unknown;requestId?:string;evidence?:TranscriptEvidence[];webSources?:Array<{url:string;title:string}>};
export type CorrectionEntry={state:'sent'|'received'|'failed';input:unknown;response?:CorrectionReceipt;usage?:unknown;error?:string};
export interface CorrectionJournal {
 read(key:string):Promise<CorrectionEntry|undefined>;
 claim(key:string,input:unknown):Promise<boolean>;
 save(key:string,entry:CorrectionEntry):Promise<void>;
}
export type CorrectionPorts={
 journal:CorrectionJournal;
 answer(system:string,input:unknown,signal:AbortSignal,schema?:Record<string,unknown>,web?:boolean):Promise<CorrectionReceipt>;
 readWebEvidence(receipt:CorrectionReceipt,signal:AbortSignal):Promise<TranscriptEvidence[]>;
 saveResult?(key:string,result:TranscriptCorrection):Promise<void>;
 budgetMs?:number;
};
export type CorrectionInput={title:string;segments:TranscriptSegment[];evidence:TranscriptEvidence[];context?:string[];allowWeb?:boolean};
export type TranscriptCorrection=CorrectionResult&{status:'corrected'|'unchanged'|'unchecked';fingerprint:string;elapsedMs:number};
const WEB_KEY='terms-v1:web';
function fatal(error:unknown,signal?:AbortSignal){
 signal?.throwIfAborted();
 if(error instanceof Error&&/^(account_|learner_|job_cancelled|not_found|ai_consent|asr_consent|energy_|site_ai|transcript_checkpoint_)/.test(error.message))throw error;
}
async function once(key:string,input:unknown,ports:CorrectionPorts,invoke:()=>Promise<CorrectionReceipt>){
 const existing=await ports.journal.read(key);
 if(existing)return existing.response;
 if(!await ports.journal.claim(key,input))return (await ports.journal.read(key))?.response;
 let response:CorrectionReceipt;
 try{response=await invoke();}catch(error){
  await ports.journal.save(key,{state:'failed',input,...(error&&typeof error==='object'&&'usage' in error?{usage:error.usage}:{}),error:error instanceof Error&&/^[a-z_]{1,80}$/.test(error.message)?error.message:'transcript_call_unconfirmed'});
  throw error;
 }
 // Persist the complete wire reply before interpreting it. Invalid JSON is not retried.
 await ports.journal.save(key,{state:'received',input,response});return response;
}
async function webEvidence(input:CorrectionInput,suspects:string[],ports:CorrectionPorts,signal:AbortSignal,searchQuery?:string){
 const known=await ports.journal.read(WEB_KEY);
 if(!known&&!input.allowWeb)return [];
 const query={searchQuery:searchQuery||input.title.slice(0,80)+' 名称目录'};
 const receipt=known?.response??(!known&&suspects.length?await once(WEB_KEY,query,ports,()=>ports.answer(
  '核对规范名称，不补充课程事实',query,signal,undefined,true)):undefined);
 if(!receipt?.webSources?.length)return [];
 const key=WEB_KEY+':evidence',saved=await ports.journal.read(key);
 if(saved?.response){try{return JSON.parse(saved.response.reply) as TranscriptEvidence[];}catch{return [];}}
 if(!await ports.journal.claim(key,{urls:receipt.webSources.map(s=>s.url)}))return [];
 try{
  const evidence=await ports.readWebEvidence(receipt,signal);
  await ports.journal.save(key,{state:'received',input:{urls:receipt.webSources.map(s=>s.url)},response:{...receipt,reply:JSON.stringify(evidence)}});
  return evidence;
 }catch(error){await ports.journal.save(key,{state:'failed',input:null,error:'web_evidence_unavailable'});throw error;}
}

/** May run alongside later ASR windows. The journal limits web work per source. */
export async function prepareTranscriptTerms(input:CorrectionInput,ports:CorrectionPorts,parent?:AbortSignal){
 const signal=AbortSignal.any([...(parent?[parent]:[]),AbortSignal.timeout(ports.budgetMs??20000)]);
 try{
  if(await ports.journal.read(WEB_KEY)||!input.allowWeb)return;
  const batch=correctionBatches(input.segments)[0];if(!batch)return;
  const evidence=[...input.evidence];
  const request={title:input.title,segments:batch.map((s,id)=>({id,text:s.text,startMs:s.startMs,endMs:s.endMs})),context:input.context??[],evidence};
  const response=await once('terms-v1:prepare:'+correctionFingerprint(batch,[{id:'context',text:JSON.stringify(input.context??[])},{id:'title',text:input.title},...evidence]),request,ports,()=>ports.answer(CORRECTION_SYSTEM,request,signal,CORRECTION_SCHEMA));
  if(!response)return;
  const draft=applyTermCorrections(batch,JSON.parse(response.reply),evidence);
  if(draft.unresolved.length)await webEvidence(input,draft.unresolved,ports,AbortSignal.any([signal,AbortSignal.timeout(10000)]),draft.searchQuery);
 }catch(error){fatal(error,parent);}
}

export async function correctTranscript(input:CorrectionInput,ports:CorrectionPorts,parent?:AbortSignal):Promise<TranscriptCorrection>{
 parent?.throwIfAborted();
 const start=Date.now(),fingerprint=correctionFingerprint(input.segments,[{id:'title',text:input.title},{id:'context',text:JSON.stringify(input.context??[])},...input.evidence]);
 const resultKey='terms-v1:result:'+fingerprint,prior=await ports.journal.read(resultKey);
 if(prior?.response)return JSON.parse(prior.response.reply) as TranscriptCorrection;
 const patches:CorrectionResult['patches']=[],unresolved=new Set<string>();
 let unchecked=false;
 for(const batch of correctionBatches(input.segments)){
  parent?.throwIfAborted();
  const signal=AbortSignal.any([...(parent?[parent]:[]),AbortSignal.timeout(ports.budgetMs??20000)]);
  const evidence=[...input.evidence];
  let result:CorrectionResult|undefined;
  try{
   const saved=await ports.journal.read(WEB_KEY+':evidence');
   if(saved?.response)evidence.push(...JSON.parse(saved.response.reply) as TranscriptEvidence[]);
   const request={title:input.title,segments:batch.map((s,id)=>({id,text:s.text,startMs:s.startMs,endMs:s.endMs})),context:input.context??[],evidence};
   const key='terms-v1:batch:'+correctionFingerprint(batch,[{id:'context',text:JSON.stringify(input.context??[])},{id:'title',text:input.title},...evidence]);
   const response=await once(key,request,ports,()=>ports.answer(CORRECTION_SYSTEM,request,signal,CORRECTION_SCHEMA));
   if(!response){unchecked=true;continue;}
   result=applyTermCorrections(batch,JSON.parse(response.reply),evidence);
   if(result.unresolved.length&&input.allowWeb&&!await ports.journal.read(WEB_KEY)){
    const web=await webEvidence(input,result.unresolved,ports,AbortSignal.any([signal,AbortSignal.timeout(10000)]),result.searchQuery);
    if(web.length){
     const revised={...request,evidence:[...evidence,...web]};
     const checked=await once(key+':web',revised,ports,()=>ports.answer(CORRECTION_SYSTEM,revised,signal,CORRECTION_SCHEMA));
     if(checked)result=applyTermCorrections(batch,JSON.parse(checked.reply),revised.evidence);
    }
   }
  }catch(error){fatal(error,parent);unchecked=true;}
  if(result){
   for(const patch of result.patches){const part=batch[patch.segment];patches.push({...patch,segment:part.segment,offset:part.offset+patch.offset});}
   for(const term of result.unresolved)unresolved.add(term);
  }
 }
 const segments=input.segments.map((s,segment)=>{
  let text=s.text;
  for(const patch of patches.filter(p=>p.segment===segment).sort((a,b)=>b.offset-a.offset))text=text.slice(0,patch.offset)+patch.to+text.slice(patch.offset+patch.from.length);
  return {...s,text};
 });
 const result:TranscriptCorrection={segments,patches,unresolved:[...unresolved].filter(t=>segments.some(s=>s.text.includes(t))),fingerprint,status:unchecked?'unchecked':patches.length?'corrected':'unchanged',elapsedMs:Date.now()-start};
 if(await ports.journal.claim(resultKey,{segments:input.segments,evidence:input.evidence}))await ports.journal.save(resultKey,{state:'received',input:{segments:input.segments,evidence:input.evidence},response:{provider:'local',model:'terms-v1',reply:JSON.stringify(result)}});
 await ports.saveResult?.(fingerprint,result);return result;
}
