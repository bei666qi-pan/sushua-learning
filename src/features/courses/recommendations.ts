import type {PostgresRuntime} from '@/db/postgres/runtime';
export type CourseRecommendation={courseId:string;sessionId:string;sectionId:string;classroomId?:string;noteId?:string;questionVersionId?:string;updatedAt?:string;title:string;reason:string;startMs:number};
export async function courseRecommendations(runtime:PostgresRuntime,learnerId:string){return runtime.withTenant({learnerId},async tx=>{
 const columns='(SELECT cr.id FROM classroom_records cr WHERE cr.id=s.id) AS "classroomId",s.workspace_id AS "courseId",s.id AS "sessionId",n.id AS "sectionId",s.title,n.note_id AS "noteId",coalesce(s.last_read_at,s.updated_at) AS "updatedAt",n.start_ms AS "startMs"';
 const recent=(await tx.query<CourseRecommendation>(`SELECT ${columns},CASE WHEN s.last_section_id IS NULL THEN '从最新笔记开始' ELSE '继续上一小节' END AS reason FROM course_sessions s JOIN course_note_sections n ON n.session_id=s.id JOIN workspaces w ON w.id=s.workspace_id WHERE s.learner_id=$1 AND w.deleted_at IS NULL AND w.course_archived_at IS NULL AND n.state='ready' AND n.note_id IS NOT NULL AND (s.last_section_id IS NULL OR n.id=s.last_section_id) ORDER BY s.last_read_at DESC NULLS LAST,s.updated_at DESC,n.start_ms DESC LIMIT 1`,[learnerId])).rows[0];
 const weak=(await tx.query<CourseRecommendation>(`WITH latest AS MATERIALIZED (
 SELECT DISTINCT ON(r.question_version_id) r.question_version_id,r.correctness,r.answered_at FROM responses r JOIN attempts a ON a.id=r.attempt_id WHERE a.learner_id=$1 ORDER BY r.question_version_id,r.answered_at DESC,r.id DESC
 ) SELECT ${columns},CASE WHEN q.correctness IN ('incorrect','partial') THEN q.question_version_id END AS "questionVersionId",CASE WHEN q.correctness IN ('incorrect','partial') THEN '再看看上次答错的这一点' ELSE '你在这里标记了疑问' END AS reason
 FROM course_sessions s JOIN course_note_sections n ON n.session_id=s.id JOIN workspaces w ON w.id=s.workspace_id
 LEFT JOIN LATERAL(SELECT l.* FROM course_learning_check_items i JOIN latest l ON l.question_version_id=i.question_version_id WHERE i.section_id=n.id AND i.learner_id=$1 ORDER BY l.answered_at DESC LIMIT 1) q ON true
 WHERE s.learner_id=$1 AND w.deleted_at IS NULL AND w.course_archived_at IS NULL AND n.state='ready' AND n.note_id IS NOT NULL
 AND (q.correctness IN ('incorrect','partial') OR (q.correctness IS DISTINCT FROM 'correct' AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.marks) m WHERE m->>'type'='question' AND (m->>'seconds')::numeric*1000 BETWEEN n.start_ms AND n.end_ms)))
 ORDER BY q.answered_at DESC NULLS LAST,s.updated_at DESC LIMIT 5`,[learnerId])).rows;
 return {recentSection:recent,needsConsolidation:weak};
 });}
