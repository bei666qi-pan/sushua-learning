import type {TenantTransaction} from '@/db/postgres/runtime';

// Only known recoverable failures are eligible. Unknown paid outcomes stay fenced
// by the persisted draft and ASR checkpoints even when the error looks transient.
const retryable=new Set(['teacher_provider_failed','teacher_rate_limited','teacher_unavailable','sources_not_ready']);
export async function scheduleProgressiveRetry(tx:TenantTransaction,item:{id:string;session_id:string;kind:string;lease_token:string},code:string):Promise<boolean>{
 if(['live_summary','live_questions'].includes(item.kind)||!retryable.has(code))return false;
 const result=await tx.query(`UPDATE course_work_items w SET state='queued',lease_token=NULL,lease_until=NULL,
  run_after=now()+interval '15 seconds',checkpoint=jsonb_set(coalesce(w.checkpoint,'{}'::jsonb),'{automaticRetry}', '1'::jsonb,true)
  WHERE w.id=$1 AND w.lease_token=$2 AND w.state='running' AND w.lease_until>now() AND coalesce(w.checkpoint->>'automaticRetry','0')='0'
   AND EXISTS(SELECT 1 FROM course_sessions s WHERE s.id=w.session_id AND s.state NOT IN ('cancelled','complete'))
   AND NOT EXISTS(SELECT 1 FROM course_note_drafts d WHERE d.work_item_id=w.id AND d.state='sent')
   AND coalesce(w.checkpoint->'asr'->>'status','') NOT IN ('sent','unknown')
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.checkpoint->'recognitions')='array' THEN w.checkpoint->'recognitions' ELSE '[]'::jsonb END) r WHERE r->>'status' IN ('sent','unknown'))
  RETURNING w.id`,[item.id,item.lease_token]);
 return result.rows.length>0;
}
