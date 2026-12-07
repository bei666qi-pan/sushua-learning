import type {TenantTransaction} from '@/db/postgres/runtime';
import type {ImportedEpisode} from './link-contract';

type Recovery={sessionId:string;sessionState:string;jobState:string|null;active:boolean;uncertain:boolean;retryable:boolean};

/** Draft receipts, not just the outer episode state, determine safe recovery. */
export async function linkRecoveries(tx:TenantTransaction,ids:string[]){
 if(!ids.length)return new Map<string,Recovery>();
 const rows=(await tx.query<Recovery>(`SELECT s.id AS "sessionId",s.state AS "sessionState",j.state AS "jobState",
  EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND w.state IN ('queued','running')) AS active,
  EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND (w.checkpoint->>'noteCallState'='sent' OR w.error_code IN ('note_generation_uncertain','asr_outcome_unknown') OR EXISTS(SELECT 1 FROM course_note_drafts d WHERE d.work_item_id=w.id AND d.state='sent'))) AS uncertain,
  EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND w.state IN ('failed','cancelled') AND w.checkpoint->>'noteCallState' IS DISTINCT FROM 'sent' AND coalesce(w.error_code,'') NOT IN ('note_generation_uncertain','asr_outcome_unknown') AND NOT EXISTS(SELECT 1 FROM course_note_drafts d WHERE d.work_item_id=w.id AND d.state='sent')) AS retryable
  FROM course_sessions s JOIN course_link_episodes e ON e.id=s.id LEFT JOIN course_jobs j ON j.id=e.job_id WHERE s.id=ANY($1::uuid[])`,[ids])).rows;
 return new Map(rows.map(row=>[row.sessionId,row]));
}

/** Project already-settled sessions too, including old episodes whose outer status was overwritten. */
export function linkRecovery<T extends Pick<ImportedEpisode,'stage'|'error'|'canRetry'>>(episode:T,recovery?:Recovery):T&{canRetry?:boolean}{
 if(!recovery)return episode;
 const settled=recovery.sessionState==='partial'&&!recovery.active&&['complete','failed','cancelled'].includes(recovery.jobState??'');
 const stage=settled&&!['complete','cancelled'].includes(episode.stage)?'failed':episode.stage;
 if(stage!=='failed'&&stage!=='cancelled')return episode;
 const canRetry=!recovery.uncertain||recovery.retryable;
 return {...episode,stage,...(recovery.uncertain?{canRetry,error:canRetry?'部分内容尚未完成，已有内容已保留。':'整理结果尚未确认，已有内容已保留。'}:{})};
}
