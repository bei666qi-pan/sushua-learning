import {isEnergyUnlimited} from '@/features/energy/server';
import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope,type JobEnvelope} from '@sushua/job-contracts';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {contextHash,loadTutorContext,scheduleTutorTx,type TutorRow} from '@/features/tutoring/store';
import type {TutorSource} from '@/features/tutoring/contracts';
import type {CourseActor} from './store';
import {COURSE_RETEST_DAILY_LIMIT,courseRetestDay,courseRetestDueAt,publicCourseRetestTutor,type CourseRetestItem,type CourseRetestList,type CourseRetestState,type CourseRetestView} from './retests-model';

type RetestRow={id:string;workspace_id:string;course_title?:string;classroom_id?:string;learner_id:string;question_version_id:string;attempt_id:string;origin_response_id:string;original_stem:string;context_hash:string|null;due_at:Date|string;state:CourseRetestState;explain_job_id:string|null;check_job_id:string|null;started_at:Date|string|null;completed_at:Date|string|null;selected_answer:string|null;correct:boolean|null;result:unknown;error_code:string|null};
type RegisterInput={responseId:string;attemptId?:string;questionVersionId?:string};
const iso=(value:string|Date)=>new Date(value).toISOString();
function item(row:RetestRow):CourseRetestItem{return {id:row.id,courseId:row.workspace_id,...(row.classroom_id?{classroomId:row.classroom_id}:{}),...(row.course_title?{courseTitle:row.course_title}:{}),questionVersionId:row.question_version_id,attemptId:row.attempt_id,originResponseId:row.origin_response_id,stem:row.original_stem,dueAt:iso(row.due_at),state:row.state,startedAt:row.started_at?iso(row.started_at):null,completedAt:row.completed_at?iso(row.completed_at):null,selectedAnswer:row.selected_answer,correct:row.correct,error:row.error_code};}
async function own(tx:TenantTransaction,a:CourseActor){const owned=(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL',[a.workspaceId,a.learnerId])).rows[0];if(!owned)throw Error('not_found');}
const requestFor=(r:RetestRow,mode:'explain'|'check')=>({questionVersionId:r.question_version_id,attemptId:r.attempt_id,retestId:r.id,mode,...(mode==='check'?{parentId:r.explain_job_id!}:{})});

// This hook belongs to the formal-response transaction: no model call, job dispatch,
// consent mutation or reliance on the latest response in the attempt.
export async function registerWrongResponseTx(tx:TenantTransaction,a:CourseActor,input:RegisterInput):Promise<CourseRetestItem|null>{
 const response=(await tx.query<{id:string;attempt_id:string;question_version_id:string;response:string[];correctness:string;answered_at:Date;stem:string}>(`
  SELECT r.id,r.attempt_id,r.question_version_id,r.response,r.correctness,r.answered_at,v.stem
  FROM responses r JOIN attempts attempt ON attempt.id=r.attempt_id AND attempt.workspace_id=r.workspace_id AND attempt.learner_id=$2
  JOIN question_versions v ON v.id=r.question_version_id AND v.workspace_id=r.workspace_id
  JOIN workspaces w ON w.id=r.workspace_id AND w.created_by_learner_id=$2 AND w.deleted_at IS NULL
  WHERE r.id=$1 AND r.workspace_id=$3 AND r.correctness IN ('incorrect','partial')
   AND ($4::uuid IS NULL OR r.attempt_id=$4) AND ($5::uuid IS NULL OR r.question_version_id=$5)
   AND EXISTS(SELECT 1 FROM course_learning_check_items i JOIN course_learning_checks c ON c.id=i.round_id
    JOIN course_sessions s ON s.id=c.session_id AND s.kind='classroom'
    WHERE i.workspace_id=r.workspace_id AND i.learner_id=$2 AND i.question_version_id=r.question_version_id AND i.status IN ('ready','partial'))
   AND NOT EXISTS(SELECT 1 FROM responses earlier JOIN attempts ea ON ea.id=earlier.attempt_id AND ea.learner_id=$2
    WHERE earlier.workspace_id=r.workspace_id AND earlier.question_version_id=r.question_version_id AND earlier.correctness IN ('incorrect','partial')
     AND (earlier.answered_at,earlier.id)<(r.answered_at,r.id))`,[input.responseId,a.learnerId,a.workspaceId,input.attemptId??null,input.questionVersionId??null])).rows[0];
 if(!response)return null;
 await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('course-retest:'||$1,0))",[a.learnerId]);
 const previous=(await tx.query<RetestRow>('SELECT * FROM course_retests WHERE learner_id=$1 AND question_version_id=$2',[a.learnerId,response.question_version_id])).rows[0];
 if(previous)return item(previous);
 let hash:string|null=null;
 try{hash=contextHash(await loadTutorContext(tx,a.learnerId,{questionVersionId:response.question_version_id,attemptId:response.attempt_id,responseId:response.id,mode:'explain'}));}
 catch(error){if(!(error instanceof Error)||!['tutor_not_found','tutor_sources_unavailable'].includes(error.message))throw error;}
 const row=(await tx.query<RetestRow>(`INSERT INTO course_retests(id,workspace_id,learner_id,question_version_id,attempt_id,origin_response_id,original_response,original_stem,context_hash,due_at,state,error_code)
  VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12) RETURNING *`,[uuidv7(),a.workspaceId,a.learnerId,response.question_version_id,response.attempt_id,response.id,JSON.stringify({response:response.response,correctness:response.correctness}),response.stem,hash,courseRetestDueAt(response.answered_at),hash?'scheduled':'paused',hash?null:'course_retest_sources_unavailable'])).rows[0];
 return item(row);
}
async function sourceContext(tx:TenantTransaction,a:CourseActor,r:RetestRow):Promise<TutorSource[]|null>{
 if(!r.context_hash)return null;
 const current=(await tx.query<{valid:boolean}>(`SELECT q.status='ready' AND q.current_version_id=$1 AND NOT EXISTS(
  SELECT 1 FROM question_sources s JOIN document_versions v ON v.id=s.document_version_id JOIN documents d ON d.id=v.document_id
  WHERE s.question_version_id=$1 AND d.current_version_id IS DISTINCT FROM v.id) AS valid FROM question_versions v JOIN questions q ON q.id=v.question_id WHERE v.id=$1 AND v.workspace_id=$2`,[r.question_version_id,a.workspaceId])).rows[0];
 if(!current?.valid)return null;
 try{const context=await loadTutorContext(tx,a.learnerId,requestFor(r,'explain'));return contextHash(context)===r.context_hash?context.sources:null;}
 catch(error){if(error instanceof Error&&['tutor_not_found','tutor_sources_unavailable','tutor_answer_required'].includes(error.message))return null;throw error;}
}
async function tutorRow(tx:TenantTransaction,a:CourseActor,id:string|null){if(!id)return undefined;return (await tx.query<TutorRow>('SELECT l.*,j.state,j.error_code,j.progress FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE l.job_id=$1 AND l.learner_id=$2 AND l.workspace_id=$3',[id,a.learnerId,a.workspaceId])).rows[0];}
async function reusableExplanation(tx:TenantTransaction,a:CourseActor,r:RetestRow){
 const candidates=(await tx.query<TutorRow>(`SELECT l.*,j.state FROM learning_assists l JOIN jobs j ON j.id=l.job_id
  WHERE l.learner_id=$1 AND l.workspace_id=$2 AND l.question_version_id=$3 AND l.attempt_id=$4 AND l.mode='explain'
   AND j.state='succeeded' AND l.context_hash=$5 AND l.output->>'kind'='lesson' ORDER BY l.created_at DESC LIMIT 10`,[a.learnerId,a.workspaceId,r.question_version_id,r.attempt_id,r.context_hash])).rows;
 for(const candidate of candidates){try{if(contextHash(await loadTutorContext(tx,a.learnerId,candidate.request))===candidate.context_hash)return candidate.job_id;}catch(error){if(!(error instanceof Error)||!['tutor_not_found','tutor_sources_unavailable','tutor_answer_required'].includes(error.message))throw error;}}
 return null;
}
async function queuedEnvelope(tx:TenantTransaction,a:CourseActor,id:string|null):Promise<JobEnvelope[]>{
 if(!id)return [];
 const j=(await tx.query<Record<string,unknown>>("SELECT * FROM jobs WHERE id=$1 AND learner_id=$2 AND workspace_id=$3 AND state='queued'",[id,a.learnerId,a.workspaceId])).rows[0];
 return j?[parseJobEnvelope({schemaVersion:j.schema_version,id:j.id,type:j.type,workspaceId:j.workspace_id,learnerId:j.learner_id,resourceId:j.resource_id,idempotencyKey:j.idempotency_key,traceId:j.trace_id,requestedAt:iso(String(j.requested_at)),priority:j.priority,budget:j.budget})]:[];
}
async function writeState(tx:TenantTransaction,r:RetestRow,state:CourseRetestState,error:string|null=null){const next=(await tx.query<RetestRow>('UPDATE course_retests SET state=$2,error_code=$3,updated_at=now() WHERE id=$1 RETURNING *',[r.id,state,error])).rows[0];return next;}
async function readTx(tx:TenantTransaction,a:CourseActor,r:RetestRow,enabled:boolean):Promise<CourseRetestView>{
 const sources=await sourceContext(tx,a,r);
 if(!sources&&r.state!=='complete')r=await writeState(tx,r,'paused','course_retest_sources_unavailable');
 if(r.state==='scheduled'||r.state==='paused')return {item:item(r),sources:[],jobs:[]};
 let check=await tutorRow(tx,a,r.check_job_id);
 const jobs:JobEnvelope[]=[];
 if(!r.check_job_id&&r.explain_job_id&&r.state==='preparing'){
  const explain=await tutorRow(tx,a,r.explain_job_id);
  if(explain?.state==='succeeded'&&explain.output?.kind==='lesson'){
   if(enabled){const job=await scheduleTutorTx(tx,a.learnerId,requestFor(r,'check'),'course-retest:'+r.id+':check');
    r=(await tx.query<RetestRow>('UPDATE course_retests SET check_job_id=$2,updated_at=now() WHERE id=$1 RETURNING *',[r.id,job.id])).rows[0];jobs.push(job);check=await tutorRow(tx,a,job.id);
   }
  }else if(explain&&['failed','dead_lettered','cancelled'].includes(explain.state))r=await writeState(tx,r,'failed',explain.error_code??'course_retest_preparation_failed');
  else jobs.push(...await queuedEnvelope(tx,a,r.explain_job_id));
 }
 if(check?.state==='succeeded'&&check.output?.kind==='drill'){
  if(check.selected_answer){
   const correct=check.output.answer.includes(check.selected_answer);
   r=(await tx.query<RetestRow>(`UPDATE course_retests SET state='complete',selected_answer=$2,correct=$3,result=$4::jsonb,completed_at=coalesce(completed_at,now()),error_code=NULL,updated_at=now() WHERE id=$1 RETURNING *`,[r.id,check.selected_answer,correct,JSON.stringify(check.output)])).rows[0];
  }else if(r.state!=='ready')r=await writeState(tx,r,'ready');
 }else if(check&&['failed','dead_lettered','cancelled'].includes(check.state)&&r.state!=='complete')r=await writeState(tx,r,'failed',check.error_code??'course_retest_preparation_failed');
 else if(r.check_job_id&&!jobs.some(job=>job.id===r.check_job_id))jobs.push(...await queuedEnvelope(tx,a,r.check_job_id));
 const raw=check?{id:check.job_id,state:check.state,progress:check.progress,error:check.error_code,output:check.output,selectedAnswer:r.selected_answer,correct:r.correct,sources:sources??[]}:r.state==='complete'&&r.result?{id:r.check_job_id??r.id,state:'succeeded',output:r.result,selectedAnswer:r.selected_answer,correct:r.correct,sources:sources??[]}:undefined;
 const tutorItem=raw?publicCourseRetestTutor(raw):undefined;
 const publicItem=item(r);if(!enabled&&r.state==='preparing'&&!r.check_job_id)publicItem.error='course_retests_disabled';
 if(!sources&&r.state==='complete')publicItem.error='course_retest_sources_unavailable';
 return {item:publicItem,...(tutorItem?{tutorItem}:{}),sources:r.selected_answer?sources??[]:[],jobs};
}
async function lockedRetest(tx:TenantTransaction,a:CourseActor,id:string){await own(tx,a);await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('course-retest:'||$1,0))",[a.learnerId]);const r=(await tx.query<RetestRow>('SELECT * FROM course_retests WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[id,a.workspaceId,a.learnerId])).rows[0];if(!r)throw Error('not_found');return r;}
async function queue(tx:TenantTransaction,learnerId:string,now:Date){
 // Course-scoped transactions otherwise hide sibling courses through workspace
 // RLS. Temporarily widen only the workspace filter; every query still binds the
 // same learner and owned courses, and the caller's scope is restored afterward.
 const previous=(await tx.query<{value:string|null}>("SELECT current_setting('app.workspace_id',true) AS value")).rows[0].value??'';
 await tx.query("SELECT set_config('app.workspace_id','',true)");
 try{
 const counts=(await tx.query<{started:number;active:number}>(`SELECT count(*) FILTER(WHERE (started_at AT TIME ZONE 'Asia/Shanghai')::date=$2::date)::int AS started,count(*) FILTER(WHERE state IN ('preparing','ready') AND w.course_archived_at IS NULL)::int AS active FROM course_retests r JOIN workspaces w ON w.id=r.workspace_id AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL WHERE r.learner_id=$1`,[learnerId,courseRetestDay(now)])).rows[0];
 const active=(await tx.query<RetestRow>(`SELECT r.*,(SELECT cr.id FROM classroom_records cr WHERE cr.workspace_id=r.workspace_id) AS classroom_id,w.title AS course_title FROM course_retests r JOIN workspaces w ON w.id=r.workspace_id AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL AND w.course_archived_at IS NULL WHERE r.learner_id=$1 AND r.state IN ('preparing','ready') ORDER BY r.started_at,r.id LIMIT 3`,[learnerId])).rows;
 const slots=Math.max(0,Math.min(COURSE_RETEST_DAILY_LIMIT-counts.started,COURSE_RETEST_DAILY_LIMIT-counts.active));
 const due=(await tx.query<RetestRow>(`SELECT r.*,(SELECT cr.id FROM classroom_records cr WHERE cr.workspace_id=r.workspace_id) AS classroom_id,w.title AS course_title FROM course_retests r JOIN workspaces w ON w.id=r.workspace_id AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL AND w.course_archived_at IS NULL WHERE r.learner_id=$1 AND r.state='scheduled' AND r.due_at<=$2 ORDER BY r.due_at,r.id LIMIT $3`,[learnerId,now,slots])).rows;
 const totals=(await tx.query<{count:number}>(`SELECT count(*)::int AS count FROM course_retests r JOIN workspaces w ON w.id=r.workspace_id AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL AND w.course_archived_at IS NULL WHERE r.learner_id=$1 AND r.state='scheduled' AND r.due_at<=$2`,[learnerId,now])).rows[0];
 return {active,due,dueCount:totals.count+counts.active,backlogCount:Math.max(0,totals.count-due.length),started:counts.started,activeCount:counts.active};
 }finally{await tx.query("SELECT set_config('app.workspace_id',$1,true)",[previous]);}
}
export async function courseRetestCandidatesTx(tx:TenantTransaction,a:CourseActor,now=new Date()):Promise<CourseRetestItem[]>{await own(tx,a);const q=await queue(tx,a.learnerId,now);return [...q.active,...q.due].slice(0,COURSE_RETEST_DAILY_LIMIT).filter(r=>r.workspace_id===a.workspaceId).map(item);}
export function createCourseRetestStore(runtime:PostgresRuntime,options:{enabled?:()=>boolean;now?:()=>Date}={}){
 const enabled=options.enabled??(()=>isFeatureEnabled('course_retests')),now=options.now??(()=>new Date());
 return {
  async registerWrongResponse(a:CourseActor,input:RegisterInput){return runtime.withTenant(a,async tx=>{await own(tx,a);if(!enabled()){const old=(await tx.query<RetestRow>('SELECT * FROM course_retests WHERE origin_response_id=$1 AND learner_id=$2 AND workspace_id=$3',[input.responseId,a.learnerId,a.workspaceId])).rows[0];return old?item(old):null;}return registerWrongResponseTx(tx,a,input);});},
  async list(a:CourseActor):Promise<CourseRetestList>{return runtime.withTenant(a,async tx=>{await own(tx,a);const q=await queue(tx,a.learnerId,now());const rows=(await tx.query<RetestRow>(`SELECT * FROM course_retests WHERE workspace_id=$1 AND learner_id=$2 ORDER BY CASE WHEN state IN ('scheduled','preparing','ready') THEN 0 ELSE 1 END,CASE WHEN state IN ('scheduled','preparing','ready') THEN due_at END,created_at DESC LIMIT 100`,[a.workspaceId,a.learnerId])).rows;const counts=(await tx.query<{scheduled:number;active:number}>(`SELECT count(*) FILTER(WHERE state='scheduled' AND due_at<=$3)::int AS scheduled,count(*) FILTER(WHERE state IN ('preparing','ready'))::int AS active FROM course_retests WHERE workspace_id=$1 AND learner_id=$2`,[a.workspaceId,a.learnerId,now()])).rows[0];return {items:rows.map(item),dueCount:counts.scheduled+counts.active,backlogCount:Math.max(0,counts.scheduled-q.due.filter(r=>r.workspace_id===a.workspaceId).length)};});},
  async listToday(learnerId:string):Promise<CourseRetestList>{return runtime.withTenant({learnerId},async tx=>{const q=await queue(tx,learnerId,now());return {items:[...q.active,...q.due].slice(0,COURSE_RETEST_DAILY_LIMIT).map(item),dueCount:q.dueCount,backlogCount:q.backlogCount};});},
  async start(a:CourseActor,id:string):Promise<CourseRetestView>{return runtime.withTenant(a,async tx=>{
   let r=await lockedRetest(tx,a,id);if(r.state!=='scheduled')return readTx(tx,a,r,enabled());
   if(!enabled())throw Error('course_retests_disabled');if(new Date(r.due_at)>now())throw Error('course_retest_not_due');
   if((await tx.query('SELECT id FROM workspaces WHERE id=$1 AND course_archived_at IS NOT NULL',[a.workspaceId])).rows.length)throw Error('course_retest_archived');
   const sources=await sourceContext(tx,a,r);if(!sources){r=await writeState(tx,r,'paused','course_retest_sources_unavailable');return {item:item(r),sources:[],jobs:[]};}
   const q=await queue(tx,a.learnerId,now());if((!await isEnergyUnlimited(tx)&&q.started>=COURSE_RETEST_DAILY_LIMIT)||q.activeCount>=COURSE_RETEST_DAILY_LIMIT)throw Error('course_retest_daily_limit');
   const reusable=await reusableExplanation(tx,a,r);
   const job=reusable?null:await scheduleTutorTx(tx,a.learnerId,requestFor(r,'explain'),'course-retest:'+r.id+':explain');
   r=(await tx.query<RetestRow>(`UPDATE course_retests SET state='preparing',explain_job_id=$2,started_at=$3,error_code=NULL,updated_at=now() WHERE id=$1 RETURNING *`,[r.id,reusable??job!.id,now()])).rows[0];
   return reusable?readTx(tx,a,r,enabled()):{item:item(r),sources:[],jobs:[job!]};
  });},
  async read(a:CourseActor,id:string):Promise<CourseRetestView>{return runtime.withTenant(a,async tx=>readTx(tx,a,await lockedRetest(tx,a,id),enabled()));},
  async answer(a:CourseActor,id:string,answer:string):Promise<CourseRetestView>{return runtime.withTenant(a,async tx=>{
   let r=await lockedRetest(tx,a,id);if(r.selected_answer){if(r.selected_answer!==answer)throw Error('tutor_answer_conflict');return readTx(tx,a,r,enabled());}
   if(r.state==='paused')throw Error('course_retest_sources_unavailable');
   const sources=await sourceContext(tx,a,r);if(!sources){await writeState(tx,r,'paused','course_retest_sources_unavailable');return {item:item({...r,state:'paused',error_code:'course_retest_sources_unavailable'}),sources:[],jobs:[]};}
   const check=await tutorRow(tx,a,r.check_job_id);if(!check||check.state!=='succeeded'||check.output?.kind!=='drill')throw Error('course_retest_not_ready');
   if(!check.output.options.some(o=>o.id===answer))throw Error('tutor_answer_invalid');if(check.selected_answer&&check.selected_answer!==answer)throw Error('tutor_answer_conflict');
   await tx.query('UPDATE learning_assists SET selected_answer=$2,answered_at=coalesce(answered_at,now()) WHERE job_id=$1',[check.job_id,answer]);
   r=(await tx.query<RetestRow>(`UPDATE course_retests SET state='complete',selected_answer=$2,correct=$3,result=$4::jsonb,completed_at=$5,error_code=NULL,updated_at=now() WHERE id=$1 RETURNING *`,[r.id,answer,check.output.answer.includes(answer),JSON.stringify(check.output),now()])).rows[0];
   return readTx(tx,a,r,enabled());
  });}
 };
}
