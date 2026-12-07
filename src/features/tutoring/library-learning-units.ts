import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {TeacherSource,TeacherLearningUnit} from './teacher-sources';

/** Resolve only the bounded retrieved versions, never scan course note bodies. */
export async function attachLibraryLearningUnits(runtime:PostgresRuntime,learnerId:string,sources:TeacherSource[]):Promise<TeacherSource[]>{
 if(!sources.length)return sources;
 const rows=await runtime.withTenant({learnerId},tx=>tx.query<{id:string;learningUnit:TeacherLearningUnit}>(`WITH candidates AS (
  SELECT DISTINCT "workspaceId","documentVersionId" FROM jsonb_to_recordset($2::jsonb) s("workspaceId" uuid,"documentVersionId" uuid)
 ), units AS (
  SELECT c.*,n.note_id,n.session_id,n.id AS section_id,a.title,
   (SELECT r.id FROM classroom_records r WHERE r.id=n.session_id AND r.workspace_id=c."workspaceId" AND r.learner_id=$1) AS classroom_id
  FROM candidates c JOIN course_note_sections n ON n.workspace_id=c."workspaceId" AND n.document_version_id=c."documentVersionId" AND n.learner_id=$1 AND n.state='ready'
  JOIN course_artifacts a ON a.id=n.note_id AND a.workspace_id=n.workspace_id AND a.learner_id=$1 AND a.kind='note' AND coalesce(a.body->>'noteRole','')<>'organization-preview'
  UNION ALL
  SELECT c.*,a.id,NULL::uuid,NULL::uuid,a.title,NULL::uuid FROM candidates c JOIN course_artifacts a
   ON a.workspace_id=c."workspaceId" AND a.learner_id=$1 AND a.kind='note' AND coalesce(a.body->>'noteRole','')<>'organization-preview'
   AND (a.body->'sourceVersionIds' ? c."documentVersionId"::text OR a.body->'sources' @> jsonb_build_array(jsonb_build_object('documentVersionId',c."documentVersionId"::text)))
  WHERE NOT EXISTS(SELECT 1 FROM course_note_sections n WHERE n.note_id=a.id)
 )
 SELECT s.id,jsonb_strip_nulls(jsonb_build_object('noteId',u.note_id,'title',left(u.title,500),'sessionId',u.session_id,'sectionId',u.section_id,'classroomId',u.classroom_id,
  'courseTitle',left(CASE WHEN NOT w.classroom_storage THEN w.title ELSE (SELECT c.title FROM classroom_records r JOIN workspaces c ON c.id=r.course_id AND c.deleted_at IS NULL WHERE r.id=u.classroom_id AND r.learner_id=$1) END,500),
  'hasPractice',EXISTS(SELECT 1 FROM question_sources qs JOIN questions q ON q.current_version_id=qs.question_version_id AND q.workspace_id=qs.workspace_id AND q.status='ready' WHERE qs.workspace_id=s."workspaceId" AND qs.document_version_id=s."documentVersionId"))) AS "learningUnit"
 FROM jsonb_to_recordset($2::jsonb) s(id uuid,"workspaceId" uuid,"documentVersionId" uuid)
 JOIN workspaces w ON w.id=s."workspaceId" AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$1 AND m.role IN('owner','editor')
 JOIN documents d ON d.workspace_id=w.id AND d.current_version_id=s."documentVersionId" AND d.deleted_at IS NULL
 JOIN LATERAL(SELECT * FROM units u WHERE u."workspaceId"=s."workspaceId" AND u."documentVersionId"=s."documentVersionId" ORDER BY u.section_id NULLS LAST,u.note_id LIMIT 1) u ON true`,[learnerId,JSON.stringify(sources.map(({id,workspaceId,documentVersionId})=>({id,workspaceId,documentVersionId})))]));
 const units=new Map(rows.rows.map(row=>[row.id,row.learningUnit]));
 return sources.map(source=>({...source,...(units.has(source.id)?{learningUnit:units.get(source.id)}:{})}));
}
