import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {ClassroomMaterial,MaterialReference} from './classroom-model';
import {uuid} from '@/features/annotations/model';

export async function readClassroomMaterials(tx:TenantTransaction,learnerId:string,id:string){
 return (await tx.query<ClassroomMaterial>(`SELECT m->>'workspaceId' AS "workspaceId",m->>'documentVersionId' AS "documentVersionId",
  coalesce(d.filename,'资料已不可用') AS title,CASE WHEN d.id IS NULL THEN 'unavailable' ELSE v.status::text END AS status,v.error_code AS error
  FROM classroom_records r CROSS JOIN LATERAL jsonb_array_elements(r.materials) m
  LEFT JOIN workspaces w ON w.id=(m->>'workspaceId')::uuid AND w.created_by_learner_id=$2 AND w.deleted_at IS NULL
  LEFT JOIN document_versions v ON v.id=(m->>'documentVersionId')::uuid AND v.workspace_id=w.id
  LEFT JOIN documents d ON d.id=v.document_id AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL)
  WHERE r.id=$1 AND r.learner_id=$2`,[id,learnerId])).rows;
}

export function classroomMaterialsStore(runtime:PostgresRuntime){
 async function authorized(tx:TenantTransaction,learnerId:string,id:string,lock=false){
  const row=(await tx.query<{workspaceId:string;materials:MaterialReference[]}>(`SELECT workspace_id AS "workspaceId",materials FROM classroom_records WHERE id=$1 AND learner_id=$2${lock?' FOR UPDATE':''}`,[id,learnerId])).rows[0];
  if(!row)throw Error('not_found');return row;
 }
 return {
  async list(learnerId:string,id:string){return runtime.withTenant({learnerId},async tx=>{await authorized(tx,learnerId,id);return readClassroomMaterials(tx,learnerId,id);});},
  async change(learnerId:string,id:string,input:{action:'attach'|'remove';material:MaterialReference}){
   const m=input.material;
   if(!['attach','remove'].includes(input.action)||!m||!uuid(m.workspaceId)||!uuid(m.documentVersionId))throw Error('invalid_request');
   return runtime.withTenant({learnerId},async tx=>{
    const row=await authorized(tx,learnerId,id,true),same=(ref:MaterialReference)=>ref.workspaceId===m.workspaceId&&ref.documentVersionId===m.documentVersionId;
    if(input.action==='attach'){
     if(!(await tx.query(`SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id
      JOIN workspaces w ON w.id=v.workspace_id WHERE v.id=$1 AND v.workspace_id=$2 AND w.created_by_learner_id=$3
      AND w.deleted_at IS NULL AND (NOT w.classroom_storage OR w.id=$4) AND d.deleted_at IS NULL
      AND (d.current_version_id=v.id OR d.current_version_id IS NULL) AND coalesce(d.manual_mode::text,'')<>'question_bank'`,[m.documentVersionId,m.workspaceId,learnerId,row.workspaceId])).rows.length)throw Error('not_found');
     if(!row.materials.some(same)){if(row.materials.length>=9)throw Error('material_limit');row.materials.push(m);}
    }else row.materials=row.materials.filter(ref=>!same(ref));
    await tx.query('UPDATE classroom_records SET materials=$2 WHERE id=$1',[id,JSON.stringify(row.materials)]);
    // Old photo references must also be detached from the session's local source list.
    if(input.action==='remove'&&m.workspaceId===row.workspaceId)await tx.query('UPDATE course_sessions SET material_version_ids=array_remove(material_version_ids,$2::uuid) WHERE id=$1',[id,m.documentVersionId]);
    return readClassroomMaterials(tx,learnerId,id);
   });
  },
 };
}
