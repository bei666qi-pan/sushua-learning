import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';

/** Archive the owned source itself, never its notes, tasks, or recordings. */
export async function setLessonArchived(runtime:PostgresRuntime,actor:CourseActor,id:string,kind:'source'|'classroom',archived:boolean){
 return setLessonFlag(runtime,actor,id,kind,'lesson_archived_at',archived);
}

export async function setLessonPinned(runtime:PostgresRuntime,actor:CourseActor,id:string,kind:'source'|'classroom',pinned:boolean){
 return setLessonFlag(runtime,actor,id,kind,'lesson_pinned_at',pinned);
}

async function setLessonFlag(runtime:PostgresRuntime,actor:CourseActor,id:string,kind:'source'|'classroom',field:'lesson_archived_at'|'lesson_pinned_at',enabled:boolean){
 // Classroom recordings live in their own workspace; keep the learner fence and
 // explicitly validate both the folder and the classroom assignment below.
 await runtime.withTenant({learnerId:actor.learnerId,userId:actor.userId},async tx=>{
  if(!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL FOR SHARE',[actor.workspaceId,actor.learnerId])).rows.length)throw Error('not_found');
  const values=[id,actor.workspaceId,actor.learnerId,enabled];
  if(kind==='classroom'){
   const result=await tx.query(`UPDATE course_sessions s SET ${field}=CASE WHEN $4 THEN coalesce(s.${field},now()) ELSE NULL END WHERE s.id=$1 AND s.learner_id=$3 AND EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id AND r.learner_id=$3 AND r.course_id=$2) RETURNING s.id`,values);
   if(!result.rows.length)throw Error('not_found');
  }else{
   const session=await tx.query(`UPDATE course_sessions SET ${field}=CASE WHEN $4 THEN coalesce(${field},now()) ELSE NULL END WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 RETURNING id`,values);
   const episode=await tx.query(`UPDATE course_link_episodes SET ${field}=CASE WHEN $4 THEN coalesce(${field},now()) ELSE NULL END WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 RETURNING id`,values);
   if(!session.rows.length&&!episode.rows.length)throw Error('not_found');
  }
 });
 return {saved:true};
}
