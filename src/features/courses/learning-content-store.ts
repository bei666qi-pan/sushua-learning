import type {TenantTransaction} from '@/db/postgres/runtime';
import type {CourseMaterial} from './model';
import {readCourseMaterials} from './materials-store';
import {reviewRangesForContents,type LearningContent,type ReviewRange,type ReviewScope} from './review-scope';

type Actor={learnerId:string;workspaceId:string};
/** Shared catalog for directory ownership, complete counts and review scopes. */
export async function readLearningContents(tx:TenantTransaction,actor:Actor,provided?:CourseMaterial[]):Promise<LearningContent[]>{
 const materials=provided??await readCourseMaterials(tx,actor);
 const classrooms=(await tx.query<{id:string;title:string;workspaceId:string;archived:boolean}>(`/* content: classrooms */ SELECT r.id,s.title,r.workspace_id AS "workspaceId",s.lesson_archived_at IS NOT NULL AS archived
  FROM classroom_records r JOIN course_sessions s ON s.id=r.id AND s.workspace_id=r.workspace_id AND s.learner_id=r.learner_id
  JOIN workspaces w ON w.id=r.workspace_id AND w.deleted_at IS NULL
  WHERE r.course_id=$1 AND r.learner_id=$2`,[actor.workspaceId,actor.learnerId])).rows;
 const workspaces=[...new Set([actor.workspaceId,...classrooms.map(item=>item.workspaceId)])];
 const sections=(await tx.query<{id:string;sessionId:string;workspaceId:string;documentVersionId:string;title:string}>(`/* content: sections */ SELECT n.id,n.session_id AS "sessionId",n.workspace_id AS "workspaceId",n.document_version_id AS "documentVersionId",coalesce(a.title,'小节 '||row_number() OVER(PARTITION BY n.session_id ORDER BY n.start_ms,n.id)) AS title
  FROM course_note_sections n LEFT JOIN course_artifacts a ON a.id=n.note_id AND a.workspace_id=n.workspace_id AND a.learner_id=n.learner_id
  WHERE n.workspace_id=ANY($1::uuid[]) AND n.learner_id=$2 AND n.document_version_id IS NOT NULL`,[workspaces,actor.learnerId])).rows;
 const versions=(await tx.query<{currentId:string;id:string}>(`/* content: versions */ SELECT current.id AS "currentId",v.id FROM document_versions current JOIN document_versions v ON v.document_id=current.document_id AND v.workspace_id=current.workspace_id
  JOIN documents d ON d.id=current.document_id AND d.workspace_id=current.workspace_id AND d.deleted_at IS NULL
  WHERE current.id=ANY($1::uuid[]) AND current.workspace_id=$2`,[materials.flatMap(item=>item.documentVersionId?[item.documentVersionId]:[]),actor.workspaceId])).rows;
 return [
  ...materials.map(item=>{
   const ownSections=sections.filter(section=>section.workspaceId===actor.workspaceId&&section.sessionId===item.sessionId);
   const documentVersionIds=[...new Set([...(item.documentVersionId?[item.documentVersionId]:[]),...versions.filter(version=>version.currentId===item.documentVersionId).map(version=>version.id),...ownSections.map(section=>section.documentVersionId)])];
   return {id:item.id,title:item.title,kind:item.kind==='classroom'?'classroom' as const:'material' as const,workspaceId:actor.workspaceId,archived:!!item.lessonArchived,sessionId:item.sessionId??undefined,documentVersionIds,sections:ownSections,href:`/courses/${actor.workspaceId}?tab=cards&${item.sessionId?`session=${item.sessionId}`:item.episodeId?`episode=${item.episodeId}`:`document=${item.documentVersionId}`}`};
  }),
  ...classrooms.map(item=>({...item,kind:'classroom' as const,sessionId:item.id,documentVersionIds:sections.filter(section=>section.workspaceId===item.workspaceId&&section.sessionId===item.id).map(section=>section.documentVersionId),sections:sections.filter(section=>section.workspaceId===item.workspaceId&&section.sessionId===item.id),href:`/classroom/${item.id}?from=course&view=cards`})),
 ];
}

export async function resolveReviewScope(tx:TenantTransaction,learnerId:string,scope:ReviewScope){
 const course=(await tx.query<{id:string}>(`/* content: owner */ SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL`,[scope.courseId,learnerId])).rows[0];
 if(!course)throw Error('review_scope_not_found');
 const contents=await readLearningContents(tx,{learnerId,workspaceId:scope.courseId});
 const ranges=reviewRangesForContents(contents,scope);
 return {scope,contents,ranges,activeContentCount:contents.filter(item=>!item.archived).length};
}

export function reviewRangesJson(ranges:ReviewRange[]){return JSON.stringify([...ranges].sort((a,b)=>a.workspaceId.localeCompare(b.workspaceId)).map(item=>({workspace_id:item.workspaceId,document_ids:[...item.documentVersionIds].sort(),include_unscoped:item.includeUnscoped})));}

/** Require every citation to fit: a cross-material result is not a single-source result. */
export function reviewSourceFilter(workspace:string,version:string,table:'flashcard_sources'|'question_sources',parameter:string){
 const foreignKey=table==='flashcard_sources'?'flashcard_version_id':'question_version_id';
 const sources=`SELECT 1 FROM ${table} rs WHERE rs.workspace_id=${workspace} AND rs.${foreignKey}=${version}`;
 return `EXISTS(SELECT 1 FROM jsonb_to_recordset(${parameter}::jsonb) AS scope(workspace_id uuid,document_ids jsonb,include_unscoped boolean) WHERE scope.workspace_id=${workspace} AND
  ((scope.include_unscoped AND NOT EXISTS(${sources})) OR (EXISTS(${sources}) AND NOT EXISTS(${sources} AND NOT(scope.document_ids ? rs.document_version_id::text)))))`;
}

export function reviewAudioFilter(parameter:string){
 const versions=`SELECT value AS id FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(a.body->'sourceVersionIds')='array' THEN a.body->'sourceVersionIds' ELSE '[]'::jsonb END)
  UNION SELECT value->>'documentVersionId' AS id FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.body->'sources')='array' THEN a.body->'sources' ELSE '[]'::jsonb END) WHERE value->>'documentVersionId' IS NOT NULL`;
 return `EXISTS(SELECT 1 FROM jsonb_to_recordset(${parameter}::jsonb) AS scope(workspace_id uuid,document_ids jsonb,include_unscoped boolean) WHERE scope.workspace_id=a.workspace_id AND
  ((scope.include_unscoped AND NOT EXISTS(${versions})) OR (EXISTS(${versions}) AND NOT EXISTS(SELECT 1 FROM (${versions}) source WHERE NOT(scope.document_ids ? source.id)))))`;
}

export async function readReviewAvailability(tx:TenantTransaction,actor:Actor,contents:LearningContent[]){
 const ranges=reviewRangesForContents(contents,{courseId:actor.workspaceId}),rangeJson=reviewRangesJson(ranges),workspaceIds=ranges.map(item=>item.workspaceId);
 return (await tx.query<{reviewAvailable:boolean;reviewDueCount:number}>(`/* content: review availability */ WITH cards AS (
  SELECT c.id,s.reps,s.due FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
  LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$1
  WHERE c.workspace_id=ANY($2::uuid[]) AND c.status='ready' AND c.deleted_at IS NULL AND ${reviewSourceFilter('c.workspace_id','v.id','flashcard_sources','$3')})
  SELECT (EXISTS(SELECT 1 FROM cards) OR EXISTS(SELECT 1 FROM responses r JOIN attempts attempt ON attempt.id=r.attempt_id AND attempt.workspace_id=r.workspace_id JOIN question_versions v ON v.id=r.question_version_id AND v.workspace_id=r.workspace_id WHERE r.workspace_id=ANY($2::uuid[]) AND attempt.learner_id=$1 AND r.correctness IN('incorrect','partial') AND ${reviewSourceFilter('r.workspace_id','v.id','question_sources','$3')})
  OR EXISTS(SELECT 1 FROM course_artifacts a WHERE a.workspace_id=ANY($2::uuid[]) AND a.learner_id=$1 AND a.kind='audio' AND a.body->>'audioKey' IS NOT NULL AND ${reviewAudioFilter('$3')})) AS "reviewAvailable",
  (SELECT count(*)::int FROM cards WHERE reps>0 AND due<=now()) AS "reviewDueCount"`,[actor.learnerId,workspaceIds,rangeJson])).rows[0];
}
