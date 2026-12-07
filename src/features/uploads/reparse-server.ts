import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope} from '@sushua/job-contracts';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
export async function reparseUploadedDocument(learnerId:string,assetId:string,key:string){
 const job=await getPostgresServerRuntime().withTenant({learnerId},async({query})=>{
  const source=await query<{original_retention_state:string}>('SELECT original_retention_state FROM source_assets WHERE id=$1',[assetId]);
  if(source.rows[0]&&source.rows[0].original_retention_state!=='retained')throw Error('reparse_source_expired');
  const result=await query<{job:Record<string,unknown>}>('SELECT reparse_uploaded_document_v1($1,$2,$3,$4) AS job',[assetId,key,uuidv7(),uuidv7()]);
  return result.rows[0]?.job;
 });
 if(!job)throw Error('reparse_no_job');
 const envelope=parseJobEnvelope({schemaVersion:job.schema_version,id:job.id,type:job.type,workspaceId:job.workspace_id,learnerId:job.learner_id,resourceId:job.resource_id,idempotencyKey:job.idempotency_key,traceId:job.trace_id,requestedAt:new Date(String(job.requested_at)).toISOString(),priority:job.priority,budget:job.budget});
 if(job.state==='queued')await getJobDispatcherServer().dispatch(envelope);
 return {jobId:envelope.id,documentVersionId:envelope.resourceId};
}
