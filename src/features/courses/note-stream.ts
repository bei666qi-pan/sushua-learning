import {prepareTextOutput} from '@/features/energy/server';
import {transcriptDoubts} from '../audio/transcript-correction-store';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseSource} from './model';
import {streamCourseAnswer,validateCourseStreamValue,type CourseTextOptions} from './text-stream';

export type NoteGeneration={kind:'job'|'section';id:string;leaseToken:string;attempt?:number};
export type NoteDraftPart={part:number;revision:number;markdown:string;sources:CourseSource[];state:string;attempt:number};
export type NoteDraftSnapshot={state:string;attempt:number;artifactId?:string;parts:NoteDraftPart[]};
const tables={job:'course_jobs',section:'course_work_items'} as const;
const terminal=new Set(['complete','failed','cancelled']);

async function lease(tx:TenantTransaction,actor:CourseActor,generation:NoteGeneration){
 const row=(await tx.query<{attempt:number}>(`SELECT attempt FROM ${tables[generation.kind]} WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND lease_token=$4 AND state='running' AND lease_until>now() FOR UPDATE`,[generation.id,actor.workspaceId,actor.learnerId,generation.leaseToken])).rows[0];
 if(!row)throw Error('job_cancelled');return row.attempt;
}

/** Persist intent before sending, preserve receipts before validation, never replay an unknown call. */
export async function streamNoteAnswer(runtime:PostgresRuntime,actor:CourseActor,generation:NoteGeneration,part:number,sources:CourseSource[],system:string,prompt:string,options:Omit<CourseTextOptions,'feature'> & {validateReply?:(reply:string)=>void;recoverOnly?:boolean}){
 const previous=await runtime.withTenant(actor,async tx=>{
  const attempt=await lease(tx,actor,generation);
  const row=(await tx.query<{state:string;attempt:number;response:{reply:string};receipt:Record<string,unknown>;sources:CourseSource[]}>(`SELECT state,attempt,response,receipt,sources FROM course_note_drafts WHERE generation_kind=$1 AND generation_id=$2 AND part=$3`,[generation.kind,generation.id,part])).rows[0];
  if(row?.state==='complete'&&row.response){if(!Array.isArray(row.sources)||row.sources.length!==sources.length||row.sources.some((source,index)=>source.id!==sources[index].id||source.documentVersionId!==sources[index].documentVersionId||source.workspaceId!==sources[index].workspaceId||source.page!==sources[index].page||source.title!==sources[index].title||source.startMs!==sources[index].startMs||source.text!==sources[index].text))throw Error('sources_not_ready');return row;}
  if(row?.state==='rejected'&&row.receipt?.finishReason){if(options.recoverOnly||row.attempt===attempt)throw Error('teacher_provider_failed');}
  else if(row?.state==='rejected'&&row.response){if(!Array.isArray(row.sources)||row.sources.length!==sources.length||row.sources.some((source,index)=>source.id!==sources[index].id||source.documentVersionId!==sources[index].documentVersionId||source.text!==sources[index].text))throw Error('sources_not_ready');let valid=false;try{if(options.responseSchema)validateCourseStreamValue(JSON.parse(row.response.reply),options.responseSchema);options.validateReply?.(row.response.reply);valid=true;}catch(error){if(options.recoverOnly)throw error;if(row.attempt===attempt)throw Error('teacher_provider_failed');}if(valid){await tx.query("UPDATE course_note_drafts SET state='complete',revision=revision+1 WHERE generation_kind=$1 AND generation_id=$2 AND part=$3",[generation.kind,generation.id,part]);return row;}}
  if(row?.state==='sent')throw Error('note_generation_uncertain');
  if(options.recoverOnly)throw Error('sources_not_ready');
  if(row?.state==='rejected'&&row.attempt===attempt)throw Error('teacher_provider_failed');
  await tx.query(`INSERT INTO course_note_drafts(workspace_id,learner_id,job_id,work_item_id,part,attempt,state,sources) VALUES($1,$2,$3,$4,$5,$6,'sent',$7) ON CONFLICT(generation_kind,generation_id,part) DO UPDATE SET attempt=excluded.attempt,state='sent',response=NULL,receipt=NULL,revision=course_note_drafts.revision+1,updated_at=now()`,[actor.workspaceId,actor.learnerId,generation.kind==='job'?generation.id:null,generation.kind==='section'?generation.id:null,part,attempt,JSON.stringify(sources)]);
  return undefined;
 });
 const fundActualOutput=async(reply:string)=>{if(reply.length>options.maxReplyChars)await prepareTextOutput(sources.map(s=>s.text),reply.length,reply.length);};
 if(previous){await fundActualOutput(previous.response.reply);if(options.responseSchema)validateCourseStreamValue(JSON.parse(previous.response.reply),options.responseSchema);options.validateReply?.(previous.response.reply);return {...previous.receipt,reply:previous.response.reply} as {reply:string;usage?:unknown;provider?:string;model?:string};}
 let last=0;
 try{
  let result:{reply:string;usage?:unknown;provider?:string;model?:string}|undefined;
  const doubts=await transcriptDoubts(runtime,actor,[...new Set(sources.map(s=>s.documentVersionId))]);
  if(doubts.length)system+=' 以下语音词形只供内部来源核对：'+JSON.stringify(doubts)+'。正文跳过这些未确认词形及围绕它们的推导，直接整理其余有可靠依据的知识；不写待核对、词形未确认、此处不展开等处理说明，不生成疑点词表、警告块或核对附录。不能猜测词形、补造事实，原话中的真实不确定语气仍须忠实保留。';
  for await(const event of streamCourseAnswer(system,[{role:'user',content:prompt}],{...options,feature:'course.notes'})){
   const terminal=event.type!=='delta';
   if(!terminal&&!event.text.trim())continue;
   if(Date.now()-last<250&&!terminal)continue;
   const receipt=terminal?{provider:event.provider,model:event.model,usage:event.usage??null,requestId:event.requestId,providerDurationMs:event.providerDurationMs,...(event.finishReason?{finishReason:event.finishReason}:{})}:undefined;
   const reply=options.responseSchema?event.rawText!:event.text;
   await runtime.withTenant(actor,async tx=>{
    await lease(tx,actor,generation);
    await tx.query(`UPDATE course_note_drafts SET markdown=$4,state=$5,response=$6,receipt=$7,sources=$8,revision=revision+1,updated_at=now() WHERE generation_kind=$1 AND generation_id=$2 AND part=$3`,[generation.kind,generation.id,part,event.text,terminal?event.type==='done'?'complete':'rejected':'sent',terminal?JSON.stringify({reply}):null,receipt?JSON.stringify(receipt):null,JSON.stringify(sources)]);
   });last=Date.now();
   if(event.type==='rejected')throw Error('teacher_provider_failed');
   if(event.type==='done'){
    result={reply,...receipt};
    await fundActualOutput(reply);
    try{if(options.responseSchema)validateCourseStreamValue(event.value,options.responseSchema);options.validateReply?.(reply);}
    catch(error){await runtime.withTenant(actor,async tx=>{await lease(tx,actor,generation);await tx.query(`UPDATE course_note_drafts SET state='rejected',revision=revision+1 WHERE generation_kind=$1 AND generation_id=$2 AND part=$3`,[generation.kind,generation.id,part]);});throw error;}
   }
  }
  if(!result)throw Error('teacher_provider_failed');return result;
 }catch(error){
  const code=error instanceof Error?error.message:'';
  if(['teacher_unavailable','teacher_rate_limited','teacher_budget_exceeded'].includes(code))await runtime.withTenant(actor,async tx=>{await lease(tx,actor,generation);await tx.query(`UPDATE course_note_drafts SET state='prepared',revision=revision+1 WHERE generation_kind=$1 AND generation_id=$2 AND part=$3 AND state='sent' AND markdown=''`,[generation.kind,generation.id,part]);});
  throw error;
 }
}

export async function readNoteDraft(runtime:PostgresRuntime,actor:CourseActor,kind:'job'|'section',id:string,versions:Record<number,number>={}):Promise<NoteDraftSnapshot>{
 return runtime.withTenant(actor,async tx=>{
  const table=tables[kind];
  const job=(await tx.query<{state:string;attempt:number;artifactId?:string}>(`SELECT j.state,j.attempt,${kind==='job'?'j.result':'n.note_id'} AS "artifactId" FROM ${table} j ${kind==='section'?'JOIN course_note_sections n ON n.id=j.section_id':''} JOIN workspaces w ON w.id=j.workspace_id WHERE j.id=$1 AND j.workspace_id=$2 AND j.learner_id=$3 AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL ${kind==='job'?"AND (j.kind IN ('note','recording') OR j.kind='link' AND j.input ? 'episodeId') AND coalesce(j.input->>'mode','') NOT IN ('reorganize','visual','short-answer-feedback')":"AND j.kind='section'"}`,[id,actor.workspaceId,actor.learnerId])).rows[0];
  if(!job)throw Error('not_found');
  const parts=(await tx.query<NoteDraftPart>(`SELECT part,revision::integer,markdown,coalesce((SELECT jsonb_agg((source-'text')||jsonb_build_object('text','')) FROM jsonb_array_elements(sources) source),'[]'::jsonb) AS sources,state,attempt FROM course_note_drafts WHERE generation_kind=$1 AND generation_id=$2 AND revision>coalesce(($3::jsonb->>part::text)::bigint,0) ORDER BY part`,[kind,id,JSON.stringify(versions)])).rows;
  return {...job,parts};
 });
}

export async function noteDraftEvents(request:Request,read:()=>Promise<NoteDraftSnapshot>){
 const initial=await read(),encoder=new TextEncoder();let closed=false,timer:ReturnType<typeof setTimeout>|undefined;
 let stop=()=>{};
 const stream=new ReadableStream<Uint8Array>({start(controller){
  let previous:NoteDraftSnapshot|undefined;
  stop=()=>{if(closed)return;closed=true;clearTimeout(timer);request.signal.removeEventListener('abort',stop);controller.close();};
  request.signal.addEventListener('abort',stop,{once:true});
  const send=(value:NoteDraftSnapshot)=>{
   const changed=value.parts.filter(part=>!previous?.parts.some(old=>old.part===part.part&&old.revision===part.revision));
   if(!previous||changed.length||previous.state!==value.state||previous.attempt!==value.attempt)controller.enqueue(encoder.encode(`event: ${previous?'patch':'snapshot'}\ndata: ${JSON.stringify({...value,parts:changed})}\n\n`));
   else controller.enqueue(encoder.encode(': keepalive\n\n'));
   previous=value;
  };
  const until=Date.now()+55000;
  const tick=async()=>{if(closed)return;try{const value=await read();if(closed)return;send(value);if(terminal.has(value.state)||Date.now()>until){stop();return;}}catch{if(!closed){controller.enqueue(encoder.encode('event: unavailable\ndata: {}\n\n'));stop();}return;}timer=setTimeout(()=>void tick(),500);};
  send(initial);if(terminal.has(initial.state)||request.signal.aborted)stop();else timer=setTimeout(()=>void tick(),500);
 },cancel(){if(!closed){closed=true;clearTimeout(timer);request.signal.removeEventListener('abort',stop);}}});
 return new Response(stream,{headers:{'content-type':'text/event-stream; charset=utf-8','cache-control':'private, no-store','x-accel-buffering':'no'}});
}
