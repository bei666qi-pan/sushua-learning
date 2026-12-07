import {JobExecutionError} from '@/features/jobs/job-execution-error';
import {retryPostgresTransaction} from '@/db/postgres/transaction-retry';
import type {CheckCheckpoint} from '@/features/courses/ai-check-model';
import type {CheckSnapshot} from '@/features/courses/ai-check-store';
import {createHash} from 'node:crypto';
import type {PostgresRuntime,TenantContext,TenantTransaction} from '@/db/postgres/runtime';
import type {NoteNode} from '@/features/courses/model';
import type {SummaryCheckpoint} from '@/features/courses/material-summary';
import {nextNotePart,EMPTY_NOTE_CURSOR} from '@/features/courses/note-parts';
import {parseNoteSettings,DEFAULT_NOTE_SETTINGS,noteTargetCharacters,type NoteSettings} from '@/features/courses/progressive-model';
import {mergeUsageEvents,visibleCharacters,usagePoints,type UsageRates,type UsageTotals,type UsageEvent} from './usage-v2';
import {FIRST_BATCH_SIZE} from '@/features/learning/adaptive-count';

export type WorkUsage={requestId:string;runtime:PostgresRuntime;actor:TenantContext;inputEvents?:UsageEvent[];inputIncluded?:boolean};
export const QUESTION_OUTPUT_CHARACTERS=2000;
export function sourceAlreadyMetered(events:readonly UsageEvent[]){
 return events.some(event=>event.dimension==='inputChars'&&event.quantity>0&&event.id.startsWith('parse:'));
}
/** The rollout fence is the task's persisted policy, never a flag from the client. */
export async function beginWorkUsage(runtime:PostgresRuntime,actor:TenantContext,source:string,id:string):Promise<WorkUsage|undefined>{
 // Admission owns the frozen contract, including legacy links. Reclassifying
 // the same work here can open a second root after a compatibility migration.
 const data=await retryPostgresTransaction(()=>runtime.withTenant(actor,async tx=>
  (await tx.query<{data:{requestId:string;usageVersion?:number;inputIncluded?:boolean}|null}>(
   'SELECT energy_work_begin_v1($1,$2) AS data',[source,id])).rows[0].data));
 if(data?.usageVersion!==2)return undefined;
 const context:WorkUsage={requestId:data.requestId,runtime,actor,inputIncluded:data.inputIncluded};
 if(context.inputIncluded){
  const balance=await runtime.withTenant(actor,async tx=>(await tx.query<{data:{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data);
  context.inputIncluded=sourceAlreadyMetered(balance.events);
 }
 return context;
}
/** Protect a first result before a document can start paid recognition work. */
export async function prepareDocumentOutput(context:WorkUsage,source:string,id:string){
 if(source!=='job')return;
 await context.runtime.withTenant(context.actor,async tx=>{
  const job=(await tx.query<{type:string;mime_type:string;generate_questions?:boolean;requested_count:number|null}>(`SELECT j.type,sa.mime_type,p.generate_questions,p.requested_count FROM jobs j JOIN source_assets sa ON sa.document_version_id=j.resource_id AND sa.kind='original' LEFT JOIN learning_preparations p ON p.document_version_id=j.resource_id AND p.learner_id=j.learner_id AND p.round_number=0 WHERE j.id=$1 AND j.learner_id=$2 ORDER BY p.created_at DESC LIMIT 1`,[id,context.actor.learnerId])).rows[0];
  if(job?.type!=='document.parse'||/^(audio|video)\//.test(job.mime_type))return;
  const balance=(await tx.query<{data:Parameters<typeof fundedOutput>[0]&{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data;
  let estimate={...balance.usage,outputChars:balance.usage.outputChars+256};
  for(let count=job.generate_questions?Math.min(FIRST_BATCH_SIZE,job.requested_count??FIRST_BATCH_SIZE):0;count>=1;count--){
   const first={...balance.usage,inputChars:balance.usage.inputChars+(sourceAlreadyMetered(balance.events)?0:count*2000),outputChars:balance.usage.outputChars+count*QUESTION_OUTPUT_CHARACTERS};
   if(balance.unlimited||usagePoints(first,balance.rates,true)<=balance.points){estimate=first;break;}
  }
  const ready=(await tx.query<{ready:boolean}>('SELECT energy_usage_hold_v2($1,$2::jsonb) AS ready',[context.requestId,JSON.stringify(estimate)])).rows[0].ready;
  if(!ready)throw new JobExecutionError('energy_insufficient',{retryable:false});
 });
}
/** Find an affordable visible output before sending a paid call. */
export function fundedOutput(input:{usage:UsageTotals;rates:UsageRates;points:number;unlimited:boolean},newInputChars:number,desiredChars=Math.min(48000,Math.max(1500,Math.ceil(newInputChars*1.5)))){
 const estimate={...input.usage,inputChars:input.usage.inputChars+newInputChars};
 let low=0,high=desiredChars;
 while(low<high){const middle=Math.ceil((low+high)/2);if(input.unlimited||usagePoints({...estimate,outputChars:estimate.outputChars+middle},input.rates,true)<=input.points)low=middle;else high=middle-1;}
 return {maxReplyChars:low,maxOutputTokens:Math.min(32768,Math.max(128,Math.ceil(low*.75))),estimate:{...estimate,outputChars:estimate.outputChars+Math.max(256,low)}};
}
export async function reserveTextOutput(context:WorkUsage,texts:readonly string[],desiredChars?:number,minimumChars=256){
 const result=await context.runtime.withTenant(context.actor,async tx=>{
  const data=(await tx.query<{data:Parameters<typeof fundedOutput>[0]}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data;
  const budget=fundedOutput(data,context.inputIncluded?0:texts.reduce((n,text)=>n+visibleCharacters(text),0),desiredChars);
  if(budget.maxReplyChars<minimumChars)budget.estimate.outputChars=data.usage.outputChars+minimumChars;
  const held=(await tx.query<{ready:boolean}>('SELECT energy_usage_hold_v2($1,$2::jsonb) AS ready',[context.requestId,JSON.stringify(budget.estimate)])).rows[0].ready;
  return {held,budget};
 });
 if(!result.held||result.budget.maxReplyChars<minimumChars)throw Error('energy_insufficient');
 return result.budget;
}
function deliveredText(node:NoteNode):string{
 if(node.type==='text')return node.text??'';
 if(node.type==='inlineMath'||node.type==='blockMath')return String(node.attrs?.latex??'');
 if(node.type==='sourceCitation')return '';
 return (node.content??[]).map(deliveredText).join(['doc','bulletList','orderedList','table','tableRow'].includes(node.type)?'\n':'');
}
/** Called in the same transaction as artifact publication, before it becomes visible. */
export async function billSummaryUsage(context:WorkUsage,tx:TenantTransaction,checkpoint:SummaryCheckpoint){
 const {markdownDocument}=await import('@/features/courses/note-content');
 const previous=context.inputIncluded?[]:(await tx.query<{data:{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data.events;
 const events:UsageEvent[]=checkpoint.parts.flatMap((part,index)=>[
  ...summarySourceUsage(context,part,index,previous),
  {id:`summary:note:${index}`,dimension:'outputChars',quantity:visibleCharacters(deliveredText(markdownDocument(part.markdown,part.sources)))},
 ]);
 await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,$3,false)',[context.requestId,JSON.stringify(events),checkpoint.parts.length>0]);
}
export async function billSummaryPartUsage(context:WorkUsage,tx:TenantTransaction,part:SummaryCheckpoint['parts'][number],index:number){
 const {markdownDocument}=await import('@/features/courses/note-content');
 const previous=context.inputIncluded?[]:(await tx.query<{data:{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data.events;
 const events:UsageEvent[]=[
  ...summarySourceUsage(context,part,index,previous),
  {id:`summary:note:${index}`,dimension:'outputChars',quantity:visibleCharacters(deliveredText(markdownDocument(part.markdown,part.sources)))},
 ];
 await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,true,false)',[context.requestId,JSON.stringify(events)]);
}
function summarySourceUsage(context:WorkUsage,part:SummaryCheckpoint['parts'][number],index:number,previous:UsageEvent[]):UsageEvent[]{
 if(context.inputIncluded)return [];
 const legacyId=`summary:source:${index}`;
 if(previous.some(event=>event.id===legacyId))return [{id:legacyId,dimension:'inputChars',quantity:part.sources.reduce((n,source)=>n+visibleCharacters(source.text),0)}];
 return sourceUsageEvents(part.sources.map(source=>({id:source.documentVersionId+':'+source.id,text:source.text})));
}
export async function finishWorkUsage(context:WorkUsage){
 await retryPostgresTransaction(()=>context.runtime.withTenant(context.actor,tx=>tx.query('SELECT energy_usage_finish_v2($1)',[context.requestId])));
}

export async function billCheckUsage(context:WorkUsage,tx:TenantTransaction,checkpoint:CheckCheckpoint,target:CheckSnapshot){
 const events:UsageEvent[]=checkpoint.parts.map((part,index)=>({id:`check:input:${index}`,dimension:'inputChars',quantity:target.entries.filter(e=>part.entryIds.includes(e.id)).reduce((n,e)=>n+visibleCharacters(e.text),0)}));
 const findings=checkpoint.parts.flatMap(part=>part.findings);
 const output=findings.length?findings.map(f=>[f.reason,f.evidence.quote,f.replacement??''].join('\n')).join('\n'):'未发现有依据的疑点';
 events.push({id:'check:output',dimension:'outputChars',quantity:visibleCharacters(output)});
 await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,true,false)',[context.requestId,JSON.stringify(events)]);
}

export async function billChatUsage(context:WorkUsage,tx:TenantTransaction,input:Record<string,unknown>,body:Record<string,unknown>){
 const selection=input.context as {kind?:string;quote?:string}|undefined;
 const texts=[String(input.question??''),...(selection?.kind==='selection'?[selection.quote??'']:[])];
 const messages=body.messages as Array<{role:string;content:string}>;
 const reply=messages?.at(-1)?.role==='assistant'?messages.at(-1)!.content:'';
 const events:UsageEvent[]=[{id:'chat:input',dimension:'inputChars',quantity:texts.reduce((n,text)=>n+visibleCharacters(text),0)},{id:'chat:output',dimension:'outputChars',quantity:visibleCharacters(reply)}];
 await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,$3,false)',[context.requestId,JSON.stringify(events),!!reply.trim()]);
}

export async function billOptimizationUsage(context:WorkUsage,tx:TenantTransaction,input:Record<string,unknown>,body:Record<string,unknown>){
 const {noteTarget}=await import('@/features/courses/note-optimization');
 const base=input.sourceNoteBody as {content:NoteNode};
 const before=noteTarget(base.content,input.range as {from:number;to:number}|undefined).content;
 const after=noteTarget(body.content as NoteNode,body.selectionRange as {from:number;to:number}|undefined).content;
 const events:UsageEvent[]=[{id:'optimization:input',dimension:'inputChars',quantity:visibleCharacters(deliveredText(before))+visibleCharacters(String(input.userInstruction??''))},{id:'optimization:output',dimension:'outputChars',quantity:visibleCharacters(deliveredText(after))}];
 await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,true,false)',[context.requestId,JSON.stringify(events)]);
}
export {deliveredText};

export function sourceUsageEvents(sources:readonly {id:string;text:string}[]):UsageEvent[]{
 return sources.map(source=>({id:'source:'+createHash('sha256').update(source.id+'\0'+source.text.normalize('NFC').replace(/\r\n?/g,'\n')).digest('hex'),dimension:'inputChars',quantity:visibleCharacters(source.text)}));
}
export async function reserveGenerationOutput(context:WorkUsage,desiredChars:number){
 if(!context.inputEvents)throw Error('energy_input_missing');
 const ready=await context.runtime.withTenant(context.actor,async tx=>{
  const data=(await tx.query<{data:Parameters<typeof fundedOutput>[0]&{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data;
  const usage=mergeUsageEvents([...data.events,...context.inputEvents!]);
  return (await tx.query<{ready:boolean}>('SELECT energy_usage_hold_v2($1,$2::jsonb) AS ready',[context.requestId,JSON.stringify({...usage,outputChars:usage.outputChars+desiredChars})])).rows[0].ready;
 });
 if(!ready)throw Error('energy_insufficient');
}
export async function billGeneratedOutputs(context:WorkUsage,tx:TenantTransaction,outputs:readonly {id:string;text:string}[]){
 if(!outputs.length)return;
 if(!context.inputEvents)throw Error('energy_input_missing');
 const events:UsageEvent[]=[...context.inputEvents,...outputs.map(output=>({id:'output:'+output.id,dimension:'outputChars' as const,quantity:visibleCharacters(output.text)}))];
 const balance=(await tx.query<{data:{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data;
 const usageEstimate=mergeUsageEvents([...balance.events,...events]);
 try{for(let i=0;i<events.length;i+=500)await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,true,false)',[context.requestId,JSON.stringify(events.slice(i,i+500))]);}
 catch(error){if(error instanceof Error&&['energy_insufficient','energy_confirmation_required'].includes(error.message))throw Object.assign(error,{usageEstimate});throw error;}
}
export async function billQuestionUsage(context:WorkUsage,tx:TenantTransaction,id:string,draft:unknown){
 const value=draft as {stem:string;options:Array<{text:string}>;answer:string[];explanation?:string};
 await billGeneratedOutputs(context,tx,[{id,text:[value.stem,...value.options.map(o=>o.text),...value.answer,value.explanation??''].join('\n')}]);
}
export async function billCardUsage(context:WorkUsage,tx:TenantTransaction,ids:string[]){
 if(!ids.length)return;
 const cards=(await tx.query<{id:string;front:string;back:string}>('SELECT id,front,back FROM flashcard_versions WHERE id=ANY($1::uuid[])',[ids])).rows;
 if(cards.length!==new Set(ids).size)throw Error('energy_output_missing');
 await billGeneratedOutputs(context,tx,cards.map(c=>({id:c.id,text:c.front+'\n'+c.back})));
}

export async function usagePublication<T>(context:WorkUsage|undefined,operation:()=>Promise<T>):Promise<T>{
 try{return await operation();}catch(error){
  if(context&&error instanceof Error&&['energy_insufficient','energy_confirmation_required'].includes(error.message)){
   let estimate=(error as Error&{usageEstimate?:UsageTotals}).usageEstimate;
   const detail=(error as Error&{detail?:string}).detail;if(!estimate&&detail){try{const parsed=JSON.parse(detail);usagePoints(parsed,{inputChars:{units:1,points:0},outputChars:{units:1,points:0},audioMs:{units:1,points:0},images:{units:1,points:0}},true);estimate=parsed;}catch{}}
   if(estimate)await context.runtime.withTenant(context.actor,tx=>tx.query('SELECT energy_usage_need_v2($1,$2::jsonb)',[context.requestId,JSON.stringify(estimate)]));
   throw new JobExecutionError(error.message,{retryable:false});
  }
  throw error;
 }
}

type MeteredIrBlock={id:string;pageId:string;readingOrder:number;sourceHash:string;parentBlockId?:string;blockType?:string;headingLevel?:number;text?:string;markdown?:string;formulaLatex?:string;sourceTimeRangeMs?:[number,number]};
/** The IR has already been saved. Publish only a funded, contiguous page prefix. */
export async function fundedIr<T extends {pages:Array<{id:string;pageNumber:number}>;blocks:MeteredIrBlock[]}>(context:WorkUsage,ir:T,documentId:string,audio:boolean){
 const data=await context.runtime.withTenant(context.actor,async tx=>(await tx.query<{data:Parameters<typeof fundedOutput>[0]&{events:UsageEvent[]}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data);
 const requested=await context.runtime.withTenant(context.actor,async tx=>(await tx.query<{questions:boolean;settings:NoteSettings}>(`SELECT p.generate_questions AS questions,j.input->'noteSettings' AS settings FROM learning_preparations p JOIN course_jobs j ON j.input->>'documentVersionId'=p.document_version_id::text AND j.learner_id=p.learner_id AND j.input->>'noteLayout'='chapters-v1' AND j.result IS NULL WHERE p.document_version_id=$1 AND p.learner_id=$2 AND p.generate_notes ORDER BY p.created_at LIMIT 1`,[documentId,context.actor.learnerId])).rows[0]);
 let firstOutput=requested?.questions?8000:0;
 const parents=new Set(ir.blocks.flatMap(b=>b.parentBlockId?[b.parentBlockId]:[]));
 const blocksByPage=new Map<string,MeteredIrBlock[]>();for(const block of ir.blocks){if(parents.has(block.id))continue;const blocks=blocksByPage.get(block.pageId)??[];blocks.push(block);blocksByPage.set(block.pageId,blocks);}
 if(requested&&!requested.questions){
  const sources=ir.pages.flatMap(page=>(blocksByPage.get(page.id)??[]).sort((a,b)=>a.readingOrder-b.readingOrder).map(b=>({...b,documentVersionId:documentId,page:page.pageNumber,title:'',text:b.text??b.markdown??b.formulaLatex??''}))).slice(0,129);
  // Use the same smallest complete range and frozen detail setting as generation.
  const part=[256,500,1000,2000,4000,8000,12000].map(size=>nextNotePart(sources,EMPTY_NOTE_CURSOR,new Map(),size)).find(Boolean);
  const settings=requested.settings?parseNoteSettings(requested.settings):DEFAULT_NOTE_SETTINGS;
  firstOutput=part?Math.min(24000,noteTargetCharacters(settings,0,part.sources.map(s=>s.text).join('\n'),0,'document')*2+512):512;
 }
 const eventCache=new Map<string,UsageEvent[]>();
 const pageEvents=(page:T['pages'][number]):UsageEvent[]=>{const saved=eventCache.get(page.id);if(saved)return saved;const result=(blocksByPage.get(page.id)??[]).flatMap(b=>{
  const text=b.text??b.markdown??b.formulaLatex??'',key=`parse:${documentId}:${page.pageNumber}:${b.readingOrder}:${b.sourceHash}`;
  return [...(!context.inputIncluded?[{id:key+':input',dimension:'inputChars' as const,quantity:audio?0:visibleCharacters(text)}]:[]),{id:key+':output',dimension:'outputChars' as const,quantity:context.inputIncluded?0:visibleCharacters(text)},...(audio&&b.sourceTimeRangeMs&&!context.inputIncluded?[{id:key+':audio',dimension:'audioMs' as const,quantity:Math.max(0,b.sourceTimeRangeMs[1]-Math.max(b.sourceTimeRangeMs[0],data.usage.audioMs))}]:[])];
 });eventCache.set(page.id,result);return result;};
 const allEvents=ir.pages.flatMap(pageEvents),fullUsage=mergeUsageEvents([...data.events,...allEvents]);
 const accepted:T['pages']=[],events:UsageEvent[]=[],seen=new Map(data.events.map(event=>[event.id,event]));let acceptedUsage={...data.usage};
 let nextUsage=fullUsage;
 for(const page of ir.pages){const next={...acceptedUsage},additions=pageEvents(page),pending=new Set<string>();for(const event of additions){const prior=seen.get(event.id);if(prior&&(prior.dimension!==event.dimension||prior.quantity!==event.quantity))throw Error('energy_usage_conflict');if(!prior&&!pending.has(event.id))next[event.dimension]+=event.quantity;pending.add(event.id);}const withOutput={...next,outputChars:next.outputChars+firstOutput};if(!data.unlimited&&usagePoints(withOutput,data.rates,true)>data.points){nextUsage=withOutput;break;}accepted.push(page);events.push(...additions);for(const event of additions)seen.set(event.id,event);acceptedUsage=next;}
 const partial=accepted.length<ir.pages.length;
 if(partial)await context.runtime.withTenant(context.actor,async tx=>{
  await tx.query('SELECT energy_usage_need_v2($1,$2::jsonb)',[context.requestId,JSON.stringify(nextUsage)]);
  await tx.query("UPDATE jobs SET energy_need=$3::jsonb WHERE resource_id=$1 AND learner_id=$2 AND type='document.parse' AND state='running'",[documentId,context.actor.learnerId,JSON.stringify({usage:nextUsage})]);
 });
 if(!accepted.length)throw new JobExecutionError('energy_insufficient',{retryable:false});
 const pageIds=new Set(accepted.map(p=>p.id));return {ir:{...ir,pages:accepted,blocks:ir.blocks.filter(b=>pageIds.has(b.pageId))},events,partial};
}
export async function billUsageEvents(context:WorkUsage,tx:TenantTransaction,events:UsageEvent[],delivered=true){
 for(let i=0;i<events.length;i+=500)await tx.query('SELECT energy_usage_record_v2($1,$2::jsonb,$3,false)',[context.requestId,JSON.stringify(events.slice(i,i+500)),delivered]);
}
export async function prepareMediaUsage(context:WorkUsage,durationMs:number){
 const ready=await context.runtime.withTenant(context.actor,async tx=>{const data=(await tx.query<{data:{usage:UsageTotals}}>('SELECT energy_usage_balance_v2($1) AS data',[context.requestId])).rows[0].data;return (await tx.query<{ready:boolean}>('SELECT energy_usage_hold_v2($1,$2::jsonb) AS ready',[context.requestId,JSON.stringify({...data.usage,audioMs:Math.max(data.usage.audioMs,Math.ceil(durationMs))})])).rows[0].ready;});
 if(!ready)throw new JobExecutionError('energy_insufficient',{retryable:false});
}

export async function billCourseOutput(context:WorkUsage,tx:TenantTransaction,id:string,kind:string,body:Record<string,unknown>){
 const sources=body.sources as Array<{id:string;documentVersionId:string;text:string}>|undefined;
 const text=typeof body.meterText==='string'?body.meterText:typeof body.transcript==='string'?body.transcript:body.content?deliveredText(body.content as NoteNode):'';
 context.inputEvents=context.inputIncluded?[]:sourceUsageEvents((sources??[]).map(s=>({id:s.documentVersionId+':'+s.id,text:s.text})));
 if(typeof body.meterText==='string')context.inputEvents=sourceUsageEvents([{id:'link:'+id,text:body.meterText}]);
 if(text)await billGeneratedOutputs(context,tx,[{id:'course:'+id+':text',text}]);
 if(kind==='audio'&&typeof body.durationMs==='number'&&body.durationMs>0)await tx.query('SELECT energy_usage_audio_v2($1,$2,0,$3)',[context.requestId,id,Math.ceil(body.durationMs)]);
}
