import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {TodayAction} from './today-model';

export async function readLearningState(runtime:PostgresRuntime,learnerId:string){
 return runtime.withTenant({learnerId},async tx=>{
  const state=(await tx.query<{active:boolean}>(`SELECT EXISTS(SELECT 1 FROM workspaces w WHERE w.created_by_learner_id=$1 AND w.deleted_at IS NULL AND (EXISTS(SELECT 1 FROM documents d WHERE d.workspace_id=w.id AND d.deleted_at IS NULL) OR EXISTS(SELECT 1 FROM attempts a WHERE a.workspace_id=w.id AND a.learner_id=$1) OR EXISTS(SELECT 1 FROM course_sessions s WHERE s.workspace_id=w.id AND s.learner_id=$1) OR EXISTS(SELECT 1 FROM course_jobs j WHERE j.workspace_id=w.id AND j.learner_id=$1))) AS active`,[learnerId])).rows[0];
  // Empty and archived courses, shared membership and unassigned classrooms still belong to returning learners.
  const starter=(await tx.query<{eligible:boolean}>(`SELECT NOT EXISTS(SELECT 1 FROM workspaces w WHERE w.created_by_learner_id=$1 AND w.deleted_at IS NULL) AND NOT EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.learner_id=$1 AND w.deleted_at IS NULL) AS eligible`,[learnerId])).rows[0];
  const pending=(await tx.query<{id:string;title:string;state:string}>(`SELECT r.id,s.title,s.state FROM classroom_records r JOIN course_sessions s ON s.id=r.id JOIN workspaces w ON w.id=r.workspace_id WHERE r.learner_id=$1 AND w.deleted_at IS NULL AND s.state IN ('active','finishing','partial') ORDER BY s.updated_at DESC LIMIT 3`,[learnerId])).rows;
  const recommendedTasks:TodayAction[]=pending.map(r=>({id:'classroom:'+r.id,title:r.title,reason:r.state==='active'?'继续同步本机录音':r.state==='partial'?'查看课堂内容':'正在整理，已就绪的内容可先阅读',href:r.state==='active'?`/classroom?recover=${r.id}`:`/classroom/${r.id}`,kind:r.state==='active'?'recover':'resume'}));
  return {learningState:state?.active?'active' as const:'empty' as const,starterEligible:starter?.eligible===true,recommendedTasks};
 });
}
