import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {ContentReviewSummary} from './content-review-model';
import {resolveReviewScope,reviewRangesJson,reviewSourceFilter,reviewAudioFilter} from './learning-content-store';
import type {ReviewScope} from './review-scope';

export async function readContentReview(runtime:PostgresRuntime,learnerId:string,scope:ReviewScope,enabled={flashcards:true,wrong:true}):Promise<ContentReviewSummary>{
 const resolved=await runtime.withTenant({learnerId},tx=>resolveReviewScope(tx,learnerId,scope));
 const ranges=reviewRangesJson(resolved.ranges),workspaceIds=resolved.ranges.map(item=>item.workspaceId);
 async function read<T>(work:(tx:TenantTransaction)=>Promise<T>){return runtime.withTenant({learnerId},work);}
 const flashcards=enabled.flashcards?read(async tx=>{
  const result=(await tx.query<{count:number;dueCount:number;newCount:number}>(`/* content review: flashcards */ SELECT count(*)::int AS count,count(*) FILTER(WHERE s.reps>0 AND s.due<=now())::int AS "dueCount",count(*) FILTER(WHERE s.flashcard_id IS NULL OR s.reps=0)::int AS "newCount"
   FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
   LEFT JOIN review_states s ON s.flashcard_id=c.id AND s.workspace_id=c.workspace_id AND s.learner_id=$1
   WHERE c.workspace_id=ANY($2::uuid[]) AND c.status='ready' AND c.deleted_at IS NULL AND c.created_at<=now() AND ${reviewSourceFilter('c.workspace_id','v.id','flashcard_sources','$3')}`,[learnerId,workspaceIds,ranges])).rows[0];
  return {state:'ready' as const,...result};
 }).catch(()=>({state:'error' as const,count:0,dueCount:0,newCount:0})):Promise.resolve({state:'disabled' as const,count:0,dueCount:0,newCount:0});
 const wrong=enabled.wrong?read(async tx=>{
  const result=(await tx.query<{count:number}>(`/* content review: wrong */ SELECT count(DISTINCT qv.question_id)::int AS count FROM responses r
   JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
   JOIN question_versions qv ON qv.id=r.question_version_id AND qv.workspace_id=r.workspace_id
   WHERE r.workspace_id=ANY($2::uuid[]) AND a.learner_id=$1 AND r.correctness IN('incorrect','partial') AND ${reviewSourceFilter('r.workspace_id','qv.id','question_sources','$3')}`,[learnerId,workspaceIds,ranges])).rows[0];
  return {state:'ready' as const,...result};
 }).catch(()=>({state:'error' as const,count:0})):Promise.resolve({state:'disabled' as const,count:0});
 const audio=read(async tx=>{
  const items=(await tx.query<ContentReviewSummary['audio']['items'][number]>(`/* content review: audio */ SELECT id,workspace_id AS "workspaceId",kind,title,version,body,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts a WHERE workspace_id=ANY($1::uuid[]) AND learner_id=$2 AND kind='audio' AND body->>'audioKey' IS NOT NULL AND ${reviewAudioFilter('$3')} ORDER BY updated_at DESC,id`,[workspaceIds,learnerId,ranges])).rows;
  return {state:'ready' as const,items};
 }).catch(()=>({state:'error' as const,items:[]}));
 const documents=await read(async tx=>(await tx.query<ContentReviewSummary['documents'][number]>(`/* content review: documents */ SELECT d.id,v.id AS "versionId",v.workspace_id AS "workspaceId",d.filename AS title,d.parse_status AS status,d.created_at AS "createdAt" FROM document_versions v JOIN documents d ON d.id=v.document_id AND d.workspace_id=v.workspace_id AND d.deleted_at IS NULL WHERE v.id=ANY($1::uuid[]) AND v.workspace_id=ANY($2::uuid[]) ORDER BY d.created_at,v.version DESC`,[resolved.ranges.flatMap(item=>item.documentVersionIds),workspaceIds])).rows);
 return {scope,learnerId,contents:resolved.contents,activeContentCount:resolved.activeContentCount,flashcards:await flashcards,wrong:await wrong,audio:await audio,documents};
}
