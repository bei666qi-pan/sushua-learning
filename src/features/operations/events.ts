import type {DatabaseSync} from 'node:sqlite';
import {parseRuntimeDiagnostic,type RuntimeDiagnostic} from './runtime-diagnostic';
export const CLIENT_EVENT_CODES=['budget_exceeded','quota_exceeded','teacher_budget_exceeded','model_budget_exceeded','rate_limited','teacher_rate_limited','tutor_rate_limited','ai_queued','network','offline','timeout','teacher_timeout','ai_disabled','ai_consent_required','authentication','tutor_grounding_unconfirmed','tutor_hint_unsafe','tutor_drill_disagreement','invalid_output','insufficient_grounding','safety_refusal','unavailable','client_runtime_error','study_task_started','study_task_completed','audio_requested','audio_playback_failed','audio_generation_failed','matching_completed'] as const;
export type OperationalEvent={id:string;code:string;surface:string;state:string;origin:'client'|'server';taskId?:string;learnerId?:string;savedCount?:number;diagnostic?:RuntimeDiagnostic};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
export function parseClientOperationalEvent(body:unknown){
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid_event');const e=body as Record<string,unknown>;
 const keys=Object.keys(e).sort().join(',');
 if(!['code,id,state,surface','code,diagnostic,id,state,surface'].includes(keys)||!uuid(e.id)||!CLIENT_EVENT_CODES.includes(e.code as typeof CLIENT_EVENT_CODES[number])||!['ai_feedback','browser','course_learning'].includes(String(e.surface))||!['shown','retry_clicked','runtime_error','started','completed','failed'].includes(String(e.state)))throw Error('invalid_event');
 if(e.diagnostic!==undefined&&(e.code!=='client_runtime_error'||e.surface!=='browser'||e.state!=='runtime_error'))throw Error('invalid_event');
 return {id:e.id as string,code:e.code as string,surface:e.surface as string,state:e.state as string,...(e.diagnostic!==undefined?{diagnostic:parseRuntimeDiagnostic(e.diagnostic)}:{})};
}
export function createOperationalEvents(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS operational_events(id TEXT PRIMARY KEY,origin TEXT NOT NULL,surface TEXT NOT NULL,code TEXT NOT NULL,state TEXT NOT NULL,task_id TEXT,learner_id TEXT,saved_count INTEGER,created_at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS operational_events_time ON operational_events(created_at);CREATE TABLE IF NOT EXISTS operational_runtime_diagnostics(event_id TEXT PRIMARY KEY,diagnostic TEXT NOT NULL CHECK(json_valid(diagnostic)),created_at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS operational_runtime_diagnostics_time ON operational_runtime_diagnostics(created_at);`);
 return {
  record(e:OperationalEvent){
   if(!uuid(e.id)||!['client','server'].includes(e.origin)||![e.surface,e.code,e.state].every(v=>/^[a-z][a-z0-9_.-]{0,100}$/.test(v))||e.taskId&&!uuid(e.taskId)||e.learnerId&&!uuid(e.learnerId)||e.savedCount!==undefined&&(!Number.isInteger(e.savedCount)||e.savedCount<0||e.savedCount>100000))throw Error('invalid_event');
   if(e.diagnostic&&(e.origin!=='client'||e.code!=='client_runtime_error'||e.surface!=='browser'||e.state!=='runtime_error'))throw Error('invalid_event');
   const diagnostic=e.diagnostic?parseRuntimeDiagnostic(e.diagnostic):undefined,now=Date.now();
   db.prepare('INSERT OR IGNORE INTO operational_events VALUES(?,?,?,?,?,?,?,?,?)').run(e.id,e.origin,e.surface,e.code,e.state,e.taskId??null,e.learnerId??null,e.savedCount??null,now);
   if(diagnostic){
    db.prepare("INSERT OR IGNORE INTO operational_runtime_diagnostics SELECT id,?,? FROM operational_events WHERE id=? AND origin='client' AND learner_id IS ? AND code='client_runtime_error' AND surface='browser' AND state='runtime_error'").run(JSON.stringify(diagnostic),now,e.id,e.learnerId??null);
   }
   db.prepare('DELETE FROM operational_runtime_diagnostics WHERE event_id IN (SELECT event_id FROM operational_runtime_diagnostics WHERE created_at<? ORDER BY created_at LIMIT 100)').run(now-7*86400000);
  },
  read(days:number){
   if(![1,7,30].includes(days))throw Error('invalid_event_range');
   const rows=db.prepare('SELECT e.id,e.origin,e.surface,e.code,e.state,e.task_id AS taskId,e.saved_count AS savedCount,e.created_at AS createdAt,d.diagnostic FROM operational_events e LEFT JOIN operational_runtime_diagnostics d ON d.event_id=e.id AND d.created_at>=? WHERE e.created_at>=? ORDER BY e.created_at DESC LIMIT 200').all(Date.now()-7*86400000,Date.now()-days*86400000) as Array<{id:string;code:string;diagnostic:string|null;[key:string]:unknown}>;
   return rows.map(({diagnostic,...row})=>{try{return diagnostic?{...row,diagnostic:parseRuntimeDiagnostic(JSON.parse(diagnostic))}:row;}catch{return row;}});
  },
 };
}
