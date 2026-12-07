import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {DocumentParseTarget} from '../documents/document-parse';

export function createAudioJobAuthorization(runtime:PostgresRuntime){
 return async(target:DocumentParseTarget)=>runtime.withTenant({learnerId:target.jobId},async({query})=>{
  // Existing restricted function checks running job, current version, deletion and clean scan.
  const result=await query<{result:Record<string,unknown>}>(
   'SELECT start_document_parse_v1($1,now()) AS result',[target.jobId]);
  const row=result.rows[0]?.result;
  if(!row||row.workspace_id!==target.workspaceId||row.document_id!==target.documentId
   ||row.document_version_id!==target.documentVersionId||row.source_asset_id!==target.sourceAssetId
   ||row.source_object_key!==target.sourceObjectKey||row.source_sha256!==target.sourceSha256
   ||Number(row.size_bytes)!==target.sizeBytes||row.mime_type!==target.mimeType)throw new Error('audio_authorization_mismatch');
  const config=row.parse_config as Record<string,unknown>|undefined;
  const processing=(config?.audioProcessing??config?.audioTranscriptionConsent) as Record<string,unknown>|undefined;
  const learnerId=typeof processing?.learnerId==='string'?processing.learnerId:undefined;
  if(learnerId)await query('SELECT assert_learner_access_v1($1)',[learnerId]);
  return {learnerId,scanStatus:'clean',aiConsent:true};
 });
}
