import {unresolvedOriginalVisual} from '@/features/learning/original-structure';
import {validateCourseReferences} from './source-validation';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {createFlashcardVersionReader} from '@/features/flashcards/card-version-reader';
import {createFlashcardManager} from '@/features/flashcards/card-manage-module';
import {createQuestionReadModule} from '@/features/questions/question-read-module';
import {createQuestionManagement,type QuestionEdit} from '@/features/questions/question-management';
import {usagePoints,visibleCharacters,type UsageRates} from '@/features/energy/usage-v2';
import type {CourseActor} from './store';
import type {CourseSource,NoteNode} from './model';
import {checkBatches,applyCheckPatches,applyQuestionCheck,noteCheckEntries,questionCheckEntries,type CheckEntry,type CheckFinding,type CheckSource} from './ai-check-model';
export type CheckTarget={kind:'note'|'question'|'flashcard';id:string;version:string};
export type CheckSnapshot={target:CheckTarget;base:Record<string,unknown>;entries:CheckEntry[];sources:CheckSource[];questionType?:string;documentVersionId?:string;evidenceIncomplete:boolean};
export type CheckQuote={version:number;points:number;inputChars:number;maxReplyChars:number;snapshot:CheckSnapshot};
export function createAICheckStore(runtime:PostgresRuntime){
 async function snapshot(actor:CourseActor,target:CheckTarget):Promise<CheckSnapshot>{
  if(target.kind==='note')return runtime.withTenant(actor,async tx=>{
   const note=(await tx.query<{body:Record<string,unknown>;version:number}>('SELECT body,version FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind=\'note\'',[target.id,actor.workspaceId,actor.learnerId])).rows[0];
   if(!note||note.body.noteRole==='ai-check')throw Error('not_found');if(String(note.version)!==target.version)throw Error('version_conflict');
   const content=note.body.content as NoteNode;if(!content||content.type!=='doc')throw Error('ai_check_target_too_large');const entries=noteCheckEntries(content);
   const references=Array.isArray(note.body.sources)?note.body.sources as CourseSource[]:[];
   const allIds=[...new Set(references.filter(s=>s&&typeof s.id==='string').map(s=>s.id))];
   const ids=allIds.filter(id=>/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id));
   const all=(await tx.query<CheckSource>("SELECT b.id,coalesce(nullif(b.markdown,''),b.text) AS text FROM blocks b JOIN document_versions v ON v.id=b.document_version_id JOIN documents d ON d.id=v.document_id WHERE b.id=ANY($1::uuid[]) AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL) AND coalesce(nullif(b.markdown,''),b.text,'')<>'' ORDER BY b.id LIMIT 1001",[ids])).rows;
   const transcripts=references.filter(s=>s?.kind==='transcript'&&typeof s.text==='string');
   if(transcripts.length)try{await validateCourseReferences(tx,actor,transcripts,typeof note.body.sessionId==='string'?{kind:'classroom',classroomId:note.body.sessionId}:undefined);all.push(...transcripts.map(s=>({id:s.id,text:s.text})));}catch(error){if(!(error instanceof Error&&error.message==='sources_not_ready'))throw error;}
   const sources:CheckSource[]=[];let size=0;for(const source of all){if(size+source.text.length>40000)break;sources.push(source);size+=source.text.length;}
   return {target,base:{content},entries,sources,evidenceIncomplete:sources.length!==allIds.length};
  });
  if(target.kind==='flashcard'){
   const card=await createFlashcardVersionReader(runtime).read(actor,{workspaceId:actor.workspaceId,versionId:target.version});
   if(!card||card.cardId!==target.id)throw Error('not_found');
   await runtime.withTenant(actor,async tx=>{if(!(await tx.query("SELECT c.id FROM flashcards c JOIN workspace_members m ON m.workspace_id=c.workspace_id AND m.learner_id=$4 AND m.role IN('owner','editor') WHERE c.id=$1 AND c.workspace_id=$2 AND c.current_version_id=$3 AND c.deleted_at IS NULL",[target.id,actor.workspaceId,target.version,actor.learnerId])).rows.length)throw Error('version_conflict');});
   const available=card.sources.filter(source=>source.available),sources:CheckSource[]=[];let size=0;
   for(const source of available){if(size+source.quote.length>40000)break;sources.push({id:source.blockId,text:source.quote});size+=source.quote.length;}
   return {target,base:{front:card.front,back:card.back},entries:[{id:'front',label:'问题',text:card.front},{id:'back',label:'答案',text:card.back}],sources,evidenceIncomplete:sources.length!==card.sources.length||sources.length===0};
  }
  const reader=createQuestionReadModule(runtime),q=await reader.getQuestionVersion(actor,{questionVersionId:target.version});
  if(q.workspaceId!==actor.workspaceId||q.id!==target.id)throw Error('not_found');
  await runtime.withTenant(actor,async tx=>{if(!(await tx.query("SELECT id FROM questions WHERE id=$1 AND workspace_id=$2 AND current_version_id=$3 AND EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=$2 AND learner_id=$4 AND role IN('owner','editor'))",[target.id,actor.workspaceId,target.version,actor.learnerId])).rows.length)throw Error('version_conflict');});
  const originals=await reader.getQuestionSources(actor,{questionVersionId:target.version});
  const base:QuestionEdit={stem:q.stem,options:q.options as QuestionEdit['options'],answer:q.answer as string[],explanation:q.explanation??''};
  const sources:CheckSource[]=[];let size=0;for(const [i,source] of originals.entries()){if(size+source.sourceQuote.length>40000||sources.length>=1000)break;sources.push({id:`source:${i+1}`,text:source.sourceQuote});size+=source.sourceQuote.length;}
  return {target,base:base as unknown as Record<string,unknown>,entries:questionCheckEntries(base),sources,questionType:q.type,documentVersionId:originals[0]?.documentVersionId,evidenceIncomplete:sources.length!==originals.length||unresolvedOriginalVisual(q.rubric)};
 }
 async function quote(actor:CourseActor,target:CheckTarget):Promise<CheckQuote>{
  const value=await snapshot(actor,target),inputChars=value.entries.reduce((n,e)=>n+visibleCharacters(e.text),0);
  if(!inputChars||inputChars>240000||value.entries.some(e=>e.text.length>20000))throw Error('ai_check_target_too_large');
  const maxReplyChars=Math.min(12000,Math.max(2000,Math.ceil(inputChars*.6))),parts=checkBatches(value.entries).length;
  const policy=await runtime.withTenant(actor,async tx=>(await tx.query<{data:{version:number;enabled:boolean;unlimited:boolean;config:Record<string,UsageRates>;legacy:{units:number;points:number}}}>("SELECT energy_usage_quote_policy_v2() AS data")).rows[0].data);
  const points=policy.unlimited?0:policy.enabled?usagePoints({inputChars,outputChars:maxReplyChars*parts,audioMs:0,images:0},policy.config.chat,true):Math.ceil(Math.max(10,Math.ceil(inputChars/1000))/policy.legacy.units)*policy.legacy.points;
  return {version:policy.version,points,inputChars,maxReplyChars,snapshot:value};
 }
 async function create(actor:CourseActor,target:CheckTarget,key:string,expected:{version:number;points:number}){
  const prior=await runtime.withTenant(actor,async tx=>(await tx.query<{id:string;input:{snapshot:CheckSnapshot}}>("SELECT id,input FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3",[actor.workspaceId,actor.learnerId,key])).rows[0]);
  if(prior){if(JSON.stringify(prior.input.snapshot?.target)!==JSON.stringify(target))throw Error('idempotency_conflict');return {id:prior.id};}
  const value=await quote(actor,target);
  if(value.version!==expected.version||value.points!==expected.points)throw Error('ai_check_quote_changed');
  return runtime.withTenant(actor,async tx=>{
   await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+actor.learnerId]);
   const policy=(await tx.query<{data:{version:number}}>('SELECT energy_usage_quote_policy_v2() AS data')).rows[0].data;
   if(policy.version!==value.version)throw Error('ai_check_quote_changed');
   const hash=createHash('sha256').update(JSON.stringify({target,version:value.version})).digest('hex');
   const existing=(await tx.query<{id:string;input_hash:string}>('SELECT id,input_hash FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3',[actor.workspaceId,actor.learnerId,key])).rows[0];
   if(existing){if(existing.input_hash!==hash)throw Error('idempotency_conflict');return {id:existing.id};}
   const active=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM course_jobs WHERE learner_id=$1 AND state IN('queued','running')",[actor.learnerId])).rows[0].count;
   if(active>=3)throw Error('course_quota_exceeded');
   const daily=(await tx.query<{count:number;unlimited:boolean}>("SELECT count(*)::int AS count,energy_unlimited_v1() AS unlimited FROM course_jobs WHERE learner_id=$1 AND created_at>=date_trunc('day',now())",[actor.learnerId])).rows[0];if(!daily.unlimited&&daily.count>=30)throw Error('course_quota_exceeded');
   const input={mode:'ai-check',snapshot:value.snapshot,quotedPoints:value.points,maxReplyChars:value.maxReplyChars};
   return (await tx.query<{id:string}>('INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,\'note\',$4,$5,$6) RETURNING id',[uuidv7(),actor.workspaceId,actor.learnerId,JSON.stringify(input),hash,key])).rows[0];
  });
 }
 async function read(actor:CourseActor,id:string){return runtime.withTenant(actor,async tx=>{
  const job=(await tx.query<{id:string;state:string;error:string|null;restartable:boolean;input:{snapshot:CheckSnapshot};body:{findings:CheckFinding[];applied?:unknown}|null}>("SELECT j.id,j.state,j.error,j.input,a.body,(j.state='failed' AND NOT(j.note_checkpoint ? 'pending') AND j.attempt<3 AND j.created_at>now()-interval '1 day') AS restartable FROM course_jobs j LEFT JOIN course_artifacts a ON a.id=j.result WHERE j.id=$1 AND j.workspace_id=$2 AND j.learner_id=$3 AND j.input->>'mode'='ai-check'",[id,actor.workspaceId,actor.learnerId])).rows[0];
  if(!job)throw Error('not_found');
  return {id:job.id,state:job.state,error:job.error,restartable:job.restartable,target:job.input.snapshot.target,entries:job.input.snapshot.entries.map(e=>({id:e.id,label:e.label})),evidenceIncomplete:job.input.snapshot.evidenceIncomplete,findings:job.body?.findings??[],applied:job.body?.applied};
 });}
 async function apply(actor:CourseActor,id:string,selected:string[]){
  const saved=await runtime.withTenant(actor,async tx=>{
   const job=(await tx.query<{resultId:string;input:{snapshot:CheckSnapshot};body:{findings:CheckFinding[];applied?:unknown}}>("SELECT a.id AS \"resultId\",j.input,a.body FROM course_jobs j JOIN course_artifacts a ON a.id=j.result WHERE j.id=$1 AND j.workspace_id=$2 AND j.learner_id=$3 AND j.state='complete' AND j.input->>'mode'='ai-check' FOR UPDATE OF a",[id,actor.workspaceId,actor.learnerId])).rows[0];
   if(!job)throw Error('not_found');if(job.body.applied)return {applied:job.body.applied};
   const value=job.input.snapshot;
   if(value.target.kind==='flashcard'){
    const edit=applyCheckPatches(value.base,value.entries,job.body.findings,selected) as {front:string;back:string};
    const scoped:PostgresRuntime={withTenant:async(context,run)=>{if(context.workspaceId!==actor.workspaceId||context.learnerId!==actor.learnerId)throw Error('not_found');return run(tx);},close:async()=>{}};
    const card=await createFlashcardManager(scoped).update(actor,{workspaceId:actor.workspaceId,cardId:value.target.id,baseVersionId:value.target.version,...edit});
    const applied={id:card.id,version:card.versionId};
    await tx.query("UPDATE course_artifacts SET body=jsonb_set(body,'{applied}',$2::jsonb),version=version+1,updated_at=now() WHERE id=$1",[job.resultId,JSON.stringify(applied)]);
    return {applied};
   }
   if(value.target.kind==='question')return {snapshot:value,findings:job.body.findings,resultId:job.resultId};
   const current=(await tx.query<{version:number;body:Record<string,unknown>}>('SELECT version,body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[value.target.id,actor.workspaceId,actor.learnerId])).rows[0];
   if(!current||String(current.version)!==value.target.version)throw Error('version_conflict');
   await validateCourseReferences(tx,actor,(current.body.sources??[]) as CourseSource[],typeof current.body.sessionId==='string'?{kind:'classroom',classroomId:current.body.sessionId}:undefined);
   const patched=applyCheckPatches(value.base,value.entries,job.body.findings,selected);
   const result=(await tx.query<{version:number}>('UPDATE course_artifacts SET body=$2::jsonb,version=version+1,updated_at=now() WHERE id=$1 RETURNING version',[value.target.id,JSON.stringify({...current.body,content:patched.content})])).rows[0];
   const applied={id:value.target.id,version:String(result.version)};
   await tx.query("UPDATE course_artifacts SET body=jsonb_set(body,'{applied}',$2::jsonb),version=version+1,updated_at=now() WHERE id=$1",[job.resultId,JSON.stringify(applied)]);return {applied};
  });
  if(saved.applied)return saved;
  const value=saved.snapshot!;
  if(!value.documentVersionId)throw Error('not_found');
  const edit=applyQuestionCheck(value.base as unknown as QuestionEdit,value.questionType!,value.entries,saved.findings!,selected);
  const result=await createQuestionManagement(runtime).mutate(actor,value.documentVersionId,{action:'edit',questionId:value.target.id,baseVersionId:value.target.version,requestKey:'ai-check:'+id,edit});
  const applied={id:value.target.id,result};
  await runtime.withTenant(actor,tx=>tx.query("UPDATE course_artifacts SET body=jsonb_set(body,'{applied}',$2::jsonb),version=version+1,updated_at=now() WHERE id=$1 AND workspace_id=$3 AND learner_id=$4",[saved.resultId,JSON.stringify(applied),actor.workspaceId,actor.learnerId]));return {applied};
 }
 return {quote,create,read,apply};
}
