import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CorrectionEntry,CorrectionJournal} from './transcript-correction-run';
export type CorrectionActor={workspaceId:string;learnerId:string};
export type CorrectionScope={kind:'session'|'document'|'episode';id:string};

export function createCorrectionJournal(runtime:PostgresRuntime,actor:CorrectionActor,scope:CorrectionScope):CorrectionJournal&{bindDocument(fingerprint:string,id:string):Promise<void>}{
 const params=[actor.workspaceId,actor.learnerId,scope.kind,scope.id];
 return {
  async read(key){return runtime.withTenant(actor,async tx=>(await tx.query<{entry:CorrectionEntry}>('SELECT entry FROM audio_transcript_runs WHERE workspace_id=$1 AND learner_id=$2 AND scope=$3 AND source_id=$4 AND call_key=$5',[...params,key])).rows[0]?.entry);},
  async claim(key,input){return runtime.withTenant(actor,async tx=>{
   const result=await tx.query(`INSERT INTO audio_transcript_runs(workspace_id,learner_id,scope,session_id,document_version_id,episode_id,call_key,entry)
    VALUES($1,$2,$3,CASE WHEN $3='session' THEN $4::uuid END,CASE WHEN $3='document' THEN $4::uuid END,CASE WHEN $3='episode' THEN $4::uuid END,$5,$6)
    ON CONFLICT(scope,source_id,call_key) DO NOTHING RETURNING call_key`,[...params,key,JSON.stringify({state:'sent',input})]);return result.rows.length>0;
  });},
  async save(key,entry){await runtime.withTenant(actor,async tx=>{
   const saved=await tx.query("UPDATE audio_transcript_runs SET entry=$6,updated_at=now() WHERE workspace_id=$1 AND learner_id=$2 AND scope=$3 AND source_id=$4 AND call_key=$5 AND entry->>'state'='sent' RETURNING call_key",[...params,key,JSON.stringify(entry)]);
   if(!saved.rows.length)throw Error('transcript_checkpoint_conflict');
  });},
  async bindDocument(fingerprint,id){await runtime.withTenant(actor,async tx=>{
   const valid=await tx.query('SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND d.workspace_id=$2 AND d.deleted_at IS NULL',[id,actor.workspaceId]);if(!valid.rows.length)throw Error('not_found');
   const bound=await tx.query("UPDATE audio_transcript_runs SET result_document_version_id=$5 WHERE workspace_id=$1 AND learner_id=$2 AND scope=$3 AND source_id=$4 AND call_key=$6 AND (result_document_version_id IS NULL OR result_document_version_id=$5) RETURNING call_key",[...params,id,'terms-v1:result:'+fingerprint]);if(!bound.rows.length)throw Error('transcript_checkpoint_binding_conflict');
  });},
 };
}

/** Only sealed normalization results for this exact immutable source version. */
export async function transcriptDoubts(runtime:PostgresRuntime,actor:CorrectionActor,versionIds:string[]){
 if(!versionIds.length)return [];
 return runtime.withTenant(actor,async tx=>{
  const rows=await tx.query<{reply:string}>(`SELECT entry->'response'->>'reply' AS reply FROM audio_transcript_runs
   WHERE workspace_id=$1 AND learner_id=$2 AND result_document_version_id=ANY($3::uuid[]) AND entry->>'state'='received' AND call_key LIKE 'terms-v1:result:%'`,[actor.workspaceId,actor.learnerId,versionIds]);
  return [...new Set(rows.rows.flatMap(r=>{const value=JSON.parse(r.reply);return Array.isArray(value.unresolved)?value.unresolved.filter((t:unknown):t is string=>typeof t==='string'&&t.length<=32):[];}))] as string[];
 });
}
