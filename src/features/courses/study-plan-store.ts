import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {dateKey,type NoteNode,type CourseArtifact,type StudyTask} from './model';
import {arrangeStudyTasks,canManuallyComplete,type StudyCandidate} from './study-plan';
import {isFeatureEnabled} from '@/lib/feature-flags';
const projection='id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt"';
async function owned(tx:TenantTransaction,a:CourseActor){if(!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL',[a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');}
export async function reconcileStudyPlan<T extends Pick<CourseArtifact,'body'>>(tx:TenantTransaction,a:CourseActor,plan:T):Promise<T>{
 const tasks=(plan.body.tasks??[]) as StudyTask[],bound=tasks.filter(t=>t.target&&!t.completed);if(!bound.length)return plan;
 const includesRetests=bound.some(t=>t.target?.kind==='retest');
 const evidence=(await tx.query<{id:string;available:boolean;finished:boolean;finishedAt:string|null}>(`WITH tasks AS (SELECT value AS t FROM jsonb_array_elements($3::jsonb))
 SELECT t->>'id' AS id,
 CASE t->'target'->>'kind'
 ${includesRetests?`WHEN 'retest' THEN EXISTS(SELECT 1 FROM course_retests r JOIN question_versions v ON v.id=r.question_version_id JOIN questions q ON q.id=v.question_id WHERE r.workspace_id=$1 AND r.learner_id=$2 AND r.id=(t->'target'->>'id')::uuid AND (
  r.state='complete' AND r.selected_answer IS NOT NULL AND r.completed_at IS NOT NULL OR
  r.state IN ('scheduled','preparing','ready') AND r.context_hash IS NOT NULL AND q.status='ready' AND q.current_version_id=v.id
   AND EXISTS(SELECT 1 FROM question_sources qs WHERE qs.question_version_id=v.id AND qs.workspace_id=r.workspace_id)
   AND NOT EXISTS(SELECT 1 FROM question_sources qs LEFT JOIN document_versions dv ON dv.id=qs.document_version_id LEFT JOIN documents d ON d.id=dv.document_id
    LEFT JOIN blocks b ON b.id=qs.block_id AND b.page_id=qs.page_id AND b.document_version_id=qs.document_version_id AND b.workspace_id=qs.workspace_id
    WHERE qs.question_version_id=v.id AND (dv.id IS NULL OR dv.status<>'ready' OR d.id IS NULL OR d.deleted_at IS NOT NULL OR d.current_version_id IS DISTINCT FROM dv.id
     OR b.id IS NULL OR b.deleted_at IS NOT NULL OR b.source_hash IS DISTINCT FROM qs.source_hash))))`:''}
 WHEN 'card' THEN EXISTS(SELECT 1 FROM flashcards c WHERE c.workspace_id=$1 AND c.id=(t->'target'->>'id')::uuid AND c.deleted_at IS NULL AND c.status='ready')
 WHEN 'question' THEN EXISTS(SELECT 1 FROM questions q WHERE q.workspace_id=$1 AND q.current_version_id=(t->'target'->>'id')::uuid AND q.status='ready')
 WHEN 'note' THEN EXISTS(SELECT 1 FROM course_artifacts n WHERE n.workspace_id=$1 AND n.learner_id=$2 AND n.id=(t->'target'->>'id')::uuid AND n.kind='note' AND coalesce(n.body->>'noteRole','')<>'organization-preview')
 ELSE EXISTS(SELECT 1 FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE d.workspace_id=$1 AND d.deleted_at IS NULL AND v.id=(t->'target'->>'id')::uuid) END AS available,
 CASE ${includesRetests?`WHEN t->'target'->>'kind'='retest' THEN EXISTS(SELECT 1 FROM course_retests r WHERE r.workspace_id=$1 AND r.learner_id=$2 AND r.id=(t->'target'->>'id')::uuid AND r.state='complete' AND r.selected_answer IS NOT NULL AND r.completed_at IS NOT NULL)`:''}
 WHEN t->>'startedAt' IS NULL THEN false
 WHEN t->'target'->>'kind'='card' THEN EXISTS(SELECT 1 FROM review_logs l WHERE l.workspace_id=$1 AND l.learner_id=$2 AND l.flashcard_id=(t->'target'->>'id')::uuid AND l.created_at>=(t->>'startedAt')::timestamptz)
 WHEN t->'target'->>'kind'='question' THEN EXISTS(SELECT 1 FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE r.workspace_id=$1 AND a.learner_id=$2 AND r.question_version_id=(t->'target'->>'id')::uuid AND r.answered_at>=(t->>'startedAt')::timestamptz)
 ELSE false END AS finished,${includesRetests?`CASE WHEN t->'target'->>'kind'='retest' THEN (SELECT completed_at::text FROM course_retests r WHERE r.workspace_id=$1 AND r.learner_id=$2 AND r.id=(t->'target'->>'id')::uuid AND r.state='complete' AND r.selected_answer IS NOT NULL) ELSE now()::text END`:'now()::text'} AS "finishedAt" FROM tasks`,[a.workspaceId,a.learnerId,JSON.stringify(bound)])).rows;
 const byId=new Map(evidence.map(e=>[e.id,e]));return {...plan,body:{...plan.body,tasks:tasks.map(t=>{const e=byId.get(t.id);return e?{...t,unavailable:!e.available,progress:e.finished?1:0,completed:e.finished, ...(e.finished?{completionBasis:t.target?.kind==='retest'?'retest':t.kind==='review'?'review':'response',completedAt:t.completedAt??e.finishedAt}: {})}:t;})}};
}
async function read(tx:TenantTransaction,a:CourseActor,lock=false){const row=(await tx.query<CourseArtifact>(`SELECT ${projection} FROM course_artifacts WHERE workspace_id=$1 AND learner_id=$2 AND kind='plan' ORDER BY updated_at DESC LIMIT 1${lock?' FOR UPDATE':''}`,[a.workspaceId,a.learnerId])).rows[0];return row?reconcileStudyPlan(tx,a,row):null;}
async function candidates(tx:TenantTransaction,a:CourseActor):Promise<StudyCandidate[]>{
 const {noteMarkdown}=await import('./note-content');
 const cards=(await tx.query<{id:string;front:string;due:string}>(`SELECT c.id,v.front,s.due::text FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id JOIN review_states s ON s.flashcard_id=c.id AND s.workspace_id=c.workspace_id AND s.learner_id=$2 WHERE c.workspace_id=$1 AND c.status='ready' AND c.deleted_at IS NULL AND s.reps>0 AND s.due<=now() ORDER BY s.due,c.id LIMIT 100`,[a.workspaceId,a.learnerId])).rows;
 const wrong=(await tx.query<{id:string;stem:string;responseId:string}>(`WITH latest AS (SELECT DISTINCT ON(q.id) q.current_version_id AS id,v.stem,r.id AS "responseId",r.correctness,r.answered_at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id JOIN question_versions rv ON rv.id=r.question_version_id JOIN questions q ON q.id=rv.question_id AND q.workspace_id=r.workspace_id JOIN question_versions v ON v.id=q.current_version_id WHERE r.workspace_id=$1 AND a.learner_id=$2 AND q.status='ready' ORDER BY q.id,r.answered_at DESC,r.id DESC) SELECT * FROM latest WHERE correctness IN ('incorrect','partial') ORDER BY answered_at DESC LIMIT 100`,[a.workspaceId,a.learnerId])).rows;
 const documents=(await tx.query<{id:string;title:string}>(`SELECT d.current_version_id AS id,d.filename AS title FROM documents d WHERE d.workspace_id=$1 AND d.deleted_at IS NULL AND EXISTS(SELECT 1 FROM blocks b WHERE b.document_version_id=d.current_version_id AND b.workspace_id=d.workspace_id AND b.deleted_at IS NULL AND coalesce(b.text,b.markdown,'')<>'') ORDER BY d.created_at DESC LIMIT 100`,[a.workspaceId])).rows;
 const notes=(await tx.query<{id:string;title:string;body:Record<string,unknown>}>(`SELECT id,title,body FROM course_artifacts WHERE workspace_id=$1 AND learner_id=$2 AND kind='note' AND coalesce(body->>'noteRole','')<>'organization-preview' AND coalesce(jsonb_array_length(body->'sourceVersionIds'),0)=0 ORDER BY created_at DESC LIMIT 100`,[a.workspaceId,a.learnerId])).rows.filter(n=>n.body.content&&noteMarkdown(n.body.content as NoteNode).trim());
 // Only the bounded cross-course daily queue enters a new plan. Opening the
 // planner never generates a question or consumes a model budget.
 let retests:StudyCandidate[]=[];
 if(isFeatureEnabled('course_retests')){
  const {courseRetestCandidatesTx}=await import('./retests-store');
  const due=await courseRetestCandidatesTx(tx,a);
  retests=due.map(r=>({id:'retest:'+r.id,title:'次日再测：'+r.stem.slice(0,70),kind:'practice' as const,minutes:3,target:{kind:'retest' as const,id:r.id},reason:'首次答错已满 24 小时 · 用一道新题检查'}));
 }
 return [...retests,...notes.map(n=>({id:'learn:'+n.id,title:'阅读：'+n.title,kind:'learn' as const,minutes:10,target:{kind:'note' as const,id:n.id},reason:'回顾自己的笔记 · 10 分钟阅读'})),...cards.map(c=>({id:'review:'+c.id+':'+c.due,title:'复习：'+c.front.slice(0,70),kind:'review' as const,minutes:1,target:{kind:'card' as const,id:c.id},reason:'已到复习时间 · 1 张闪卡'})),...wrong.map(q=>({id:'practice:'+q.id+':'+q.responseId,title:'巩固：'+q.stem.slice(0,70),kind:'practice' as const,minutes:3,target:{kind:'question' as const,id:q.id},reason:'最近一次作答仍需巩固 · 1 道题'})),...documents.map(d=>({id:'learn:'+d.id,title:'阅读：'+d.title,kind:'learn' as const,minutes:10,target:{kind:'document' as const,id:d.id},reason:'回顾一份资料 · 10 分钟阅读'}))];
}
export function createStudyPlanStore(runtime:PostgresRuntime){return {
 async view(a:CourseActor){return runtime.withTenant(a,async tx=>{await owned(tx,a);const plan=await read(tx,a);const preview=plan?null:arrangeStudyTasks({today:dateKey(),dailyMinutes:30,candidates:await candidates(tx,a)});return {plan,preview};});},
 async mutate(a:CourseActor,input:{action?:string;version?:number;taskId?:string;examDate?:string;dailyMinutes?:number}){return runtime.withTenant(a,async tx=>{
 await owned(tx,a);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['study-plan:'+a.workspaceId+':'+a.learnerId]);const prior=await read(tx,a,true);
 const action=input.action??'arrange';if(!['preview','arrange','start','complete'].includes(action))throw Error('invalid_request');
 if(action!=='preview'&&prior&&input.version!==prior.version)throw Error('version_conflict');
 if(action!=='preview'&&!prior&&input.version!==undefined)throw Error('version_conflict');
 let body:Record<string,unknown>;
 if(action==='preview'||action==='arrange'){
 const previous=[...(prior?.body.tasks as StudyTask[]??[]),...(prior?.body.backlog as StudyTask[]??[])];
 body={...arrangeStudyTasks({today:dateKey(),examDate:input.examDate||undefined,dailyMinutes:input.dailyMinutes??30,candidates:await candidates(tx,a),previous})};if(action==='preview')return {preview:body,plan:prior};
 }else{
 if(!prior)throw Error('not_found');const tasks=prior.body.tasks as StudyTask[],task=tasks.find(t=>t.id===input.taskId);if(!task)throw Error('not_found');
 if(action==='complete'&&!canManuallyComplete(task))throw Error('task_requires_evidence');
 if(task.unavailable)throw Error('task_unavailable');
 if(task.completed||action==='start'&&task.startedAt)return prior;
 const now=new Date().toISOString();body={...prior.body,tasks:tasks.map(t=>t.id!==task.id?t:action==='start'?{...t,startedAt:now}:{...t,completed:true,progress:1,completedAt:now,completionBasis:'manual'})};
 }
 if(prior)return (await tx.query<CourseArtifact>(`UPDATE course_artifacts SET body=$4::jsonb,title='学习安排',version=version+1,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND version=$5 RETURNING ${projection}`,[prior.id,a.workspaceId,a.learnerId,JSON.stringify(body),prior.version])).rows[0];
 return (await tx.query<CourseArtifact>(`INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'plan','学习安排',$4::jsonb) RETURNING ${projection}`,[uuidv7(),a.workspaceId,a.learnerId,JSON.stringify(body)])).rows[0];
 });}
};}
