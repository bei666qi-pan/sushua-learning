import {reconcileStudyPlan} from './study-plan-store';
import type {CourseArtifact} from './model';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {dateKey,type StudyTask} from './model';
export type ReviewSection<T>={state:'ready'|'error'|'disabled';items:T[]};
export type ReviewSummary={courses:Array<{id:string;title:string}>;flashcards:ReviewSection<{courseId:string;dueCount:number;newCount:number}>;wrong:ReviewSection<{courseId:string;count:number}>;plans:ReviewSection<StudyTask&{courseId:string}>};
export function createReviewSummary(runtime:PostgresRuntime){return {async read(learnerId:string,options:{today?:string;flashcards?:boolean;wrong?:boolean}={}):Promise<ReviewSummary>{
 const actor={learnerId};
 const courses=await runtime.withTenant(actor,async tx=>(await tx.query<{id:string;title:string}>(`/* review: courses */ SELECT id,title FROM workspaces WHERE created_by_learner_id=$1 AND deleted_at IS NULL AND course_archived_at IS NULL ORDER BY updated_at DESC`,[learnerId])).rows);
 const ids=courses.map(c=>c.id);
 async function section<T>(enabled:boolean,read:()=>Promise<T[]>):Promise<ReviewSection<T>>{
  if(!enabled)return {state:'disabled',items:[]};
  try{return {state:'ready',items:ids.length?await read():[]};}catch{return {state:'error',items:[]};}
 }
 const [flashcards,wrong,plans]=await Promise.all([
  section(options.flashcards!==false,()=>runtime.withTenant(actor,async tx=>(await tx.query<{courseId:string;dueCount:number;newCount:number}>(`/* review: flashcards */
   SELECT c.workspace_id AS "courseId",count(*) FILTER (WHERE s.reps>0 AND s.due<=now())::int AS "dueCount",count(*) FILTER (WHERE s.flashcard_id IS NULL OR s.reps=0)::int AS "newCount"
   FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
   LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$1
   WHERE c.workspace_id=ANY($2::uuid[]) AND c.status='ready' AND c.deleted_at IS NULL AND c.created_at<=now() GROUP BY c.workspace_id`,[learnerId,ids])).rows)),
  section(options.wrong!==false,()=>runtime.withTenant(actor,async tx=>(await tx.query<{courseId:string;count:number}>(`/* review: wrong */
   SELECT r.workspace_id AS "courseId",count(DISTINCT q.id)::int AS count FROM responses r
   JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
   JOIN question_versions v ON v.id=r.question_version_id AND v.workspace_id=r.workspace_id
   JOIN questions q ON q.id=v.question_id AND q.workspace_id=r.workspace_id
   WHERE r.workspace_id=ANY($2::uuid[]) AND a.learner_id=$1 AND r.correctness IN ('incorrect','partial') GROUP BY r.workspace_id`,[learnerId,ids])).rows)),
  section(true,()=>runtime.withTenant(actor,async tx=>{
   const rows=(await tx.query<{courseId:string;body:{tasks?:StudyTask[]}}>(`/* review: plans */ SELECT DISTINCT ON(workspace_id) workspace_id AS "courseId",body FROM course_artifacts WHERE learner_id=$1 AND workspace_id=ANY($2::uuid[]) AND kind='plan' ORDER BY workspace_id,updated_at DESC`,[learnerId,ids])).rows;
   for(const row of rows){const reconciled=await reconcileStudyPlan(tx,{learnerId,workspaceId:row.courseId},{body:row.body} as CourseArtifact);row.body=reconciled.body;}
   return rows.flatMap(r=>(r.body.tasks??[]).filter(t=>!t.completed&&t.date<=(options.today??dateKey())).map(t=>({...t,courseId:r.courseId}))).sort((a,b)=>a.date.localeCompare(b.date));
  }))
 ]);
 return {courses,flashcards,wrong,plans};
}};}
