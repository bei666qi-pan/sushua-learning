import type {TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {AssistantContext} from './assistant-context';
import type {CourseSource} from './model';

export async function validateCourseReferences(tx:TenantTransaction,actor:CourseActor,references:CourseSource[],context?:AssistantContext){
 const sourceIds=references.filter(s=>s.kind!=='transcript').map(s=>s.id);
 for(const source of references.filter(s=>s.kind==='transcript')){if(context?.kind==='classroom'&&source.classroomId===context.classroomId){const found=await tx.query("SELECT 1 FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND start_ms=$4 AND end_ms=$5 AND text_content=$6 AND state='ready'",[source.classroomId,actor.workspaceId,actor.learnerId,source.startMs,source.endMs,source.text]);if(found.rows.length)continue;}throw Error('sources_not_ready');}
 if(sourceIds.length){const valid=await tx.query(`SELECT b.id FROM blocks b JOIN document_versions v ON v.id=b.document_version_id JOIN documents d ON d.id=v.document_id WHERE b.id=ANY($1::uuid[]) AND (b.workspace_id=$2 OR EXISTS(SELECT 1 FROM classroom_records cr CROSS JOIN LATERAL jsonb_array_elements(cr.materials) m WHERE cr.id=$3::uuid AND cr.workspace_id=$2 AND cr.learner_id=app_current_learner_id() AND m->>'workspaceId'=b.workspace_id::text AND m->>'documentVersionId'=b.document_version_id::text)) AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND (d.current_version_id=b.document_version_id OR d.current_version_id IS NULL)`,[sourceIds,actor.workspaceId,context?.kind==='classroom'?context.classroomId:null]);if(valid.rows.length!==new Set(sourceIds).size)throw Error('sources_not_ready');}
}
