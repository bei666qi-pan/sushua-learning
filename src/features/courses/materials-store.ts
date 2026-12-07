import type {TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseMaterial} from './model';
import {noteCanRetrySql} from './note-retry-sql';

// Both directory rows and counts use the same source identities.
const materialsSql=` WITH sessions AS (
  SELECT * FROM course_sessions WHERE workspace_id=$1 AND learner_id=$2
 ), episodes AS (
  SELECT * FROM course_link_episodes WHERE workspace_id=$1 AND learner_id=$2
 ), visible_documents AS (
  SELECT d.id,d.filename,d.parse_status,d.created_at,coalesce(d.current_version_id,
   (SELECT v.id FROM document_versions v WHERE v.document_id=d.id ORDER BY v.version DESC LIMIT 1)) AS version_id
  FROM documents d WHERE d.workspace_id=$1 AND d.deleted_at IS NULL
 ), imported AS (
  SELECT coalesce(s.id,e.id) AS id,coalesce(e.title,s.title) AS title,coalesce(s.kind,CASE WHEN e.bvid LIKE 'youtube:%' THEN 'video' ELSE 'bilibili' END) AS kind,
   coalesce(e.stage,s.state) AS status,coalesce(e.created_at,s.created_at) AS "createdAt",
   s.id AS "sessionId",e.id AS "episodeId",coalesce(s.source_document_id,e.document_version_id) AS "documentVersionId",
   e.note_id AS "noteId",coalesce(e.url,s.source_url) AS "sourceUrl",
   coalesce(nullif(s.duration_ms,0),round(e.duration*1000)::int,0) AS "durationMs",
   (SELECT count(*)::int FROM course_note_sections n WHERE n.session_id=s.id AND n.workspace_id=$1 AND n.learner_id=$2 AND n.state='ready' AND n.note_id IS NOT NULL) AS "readySections",
   e.error,e.bvid,e.page,coalesce(s.lesson_archived_at,e.lesson_archived_at) IS NOT NULL AS "lessonArchived",coalesce(s.lesson_pinned_at,e.lesson_pinned_at) AS "lessonPinnedAt"
  FROM sessions s FULL JOIN episodes e ON e.id=s.id
  WHERE s.source_document_id IS NULL OR EXISTS(SELECT 1 FROM visible_documents d WHERE d.version_id=s.source_document_id)
 )
 SELECT materials.id,title,kind,status,"createdAt","sessionId","episodeId","documentVersionId","noteId","sourceUrl","durationMs","readySections",materials.error,materials."lessonArchived",materials."lessonPinnedAt",
  summary.id AS "noteJobId",summary.state AS "noteState",summary.error AS "noteError",summary.can_retry AS "noteCanRetry" FROM (
  SELECT * FROM imported
  UNION ALL
  SELECT d.id,d.filename,'document',d.parse_status::text,d.created_at,NULL::uuid,NULL::uuid,d.version_id,(SELECT a.id FROM course_artifacts a WHERE a.workspace_id=$1 AND a.learner_id=$2 AND a.kind='note' AND coalesce(a.body->>'noteRole','') NOT IN('organization-preview','ai-check') AND (a.body->'sourceVersionIds' ? d.version_id::text OR a.body->'sources' @> jsonb_build_array(jsonb_build_object('documentVersionId',d.version_id::text))) AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(a.body->'sourceVersionIds')='array' THEN a.body->'sourceVersionIds' ELSE '[]'::jsonb END) AS note_version(source_version_id) WHERE note_version.source_version_id<>d.version_id::text) AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.body->'sources')='array' THEN a.body->'sources' ELSE '[]'::jsonb END) AS note_source(value) WHERE note_source.value->>'documentVersionId'<>d.version_id::text) ORDER BY (a.body->>'noteRole'='material-summary') DESC NULLS LAST,a.created_at DESC,a.id LIMIT 1),NULL::text,0,0,NULL::text,NULL::text,NULL::int,false,NULL::timestamptz
  FROM visible_documents d
  WHERE NOT EXISTS(SELECT 1 FROM imported i WHERE i."documentVersionId"=d.version_id)
   AND NOT EXISTS(SELECT 1 FROM course_note_sections n JOIN sessions s ON s.id=n.session_id WHERE n.document_version_id=d.version_id AND n.workspace_id=$1 AND n.learner_id=$2)
 ) materials LEFT JOIN LATERAL (SELECT j.id,j.state,j.error,${noteCanRetrySql} AS can_retry FROM course_jobs j WHERE j.workspace_id=$1 AND j.learner_id=$2 AND j.kind='note' AND j.input->>'mode'='material-summary' AND j.input->>'documentVersionId'=materials."documentVersionId"::text ORDER BY j.created_at DESC LIMIT 1) summary ON true`;
export const courseMaterialCountSql=`(SELECT count(*)::int FROM (${materialsSql.replace(/\$(1|2)\b/g,(_,index)=>index==='1'?'w.id':'$1')}) source_materials)`;

/** User-facing sources; section transcripts remain available to reading and retrieval. */
export async function readCourseMaterials(tx:TenantTransaction,a:CourseActor):Promise<CourseMaterial[]>{
 return (await tx.query<CourseMaterial>(`${materialsSql} ORDER BY bvid NULLS LAST,page NULLS LAST,"createdAt",materials.id`,[a.workspaceId,a.learnerId])).rows;
}
