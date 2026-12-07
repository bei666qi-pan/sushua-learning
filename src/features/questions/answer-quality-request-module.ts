import {assertCapacityAvailable} from '../capacity/server';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope,type JobEnvelope} from '@sushua/job-contracts';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '../ai/site-consent';
import type {AnswerQualitySummary} from './answer-quality-review';

type Actor={workspaceId:string;learnerId:string};

export function createAnswerQualityRequestModule(runtime:PostgresRuntime){
 return {
  async schedule(actor:Actor,input:{documentVersionId:string;consent?:boolean;idempotencyKey?:string;questionVersionIds?:string[]}){
   if(!uuid(actor?.workspaceId)||!uuid(actor?.learnerId)||!uuid(input?.documentVersionId))throw new Error('invalid_answer_quality_request');
   if(input.questionVersionIds!==undefined&&(!Array.isArray(input.questionVersionIds)||!input.questionVersionIds.length||input.questionVersionIds.length>100||!input.questionVersionIds.every(uuid)))throw Error('invalid_answer_quality_request');
   if(input.consent!==undefined&&typeof input.consent!=='boolean')throw new Error('invalid_answer_quality_request');
   if(input.idempotencyKey!==undefined&&(typeof input.idempotencyKey!=='string'||input.idempotencyKey.trim()!==input.idempotencyKey||input.idempotencyKey.length<1||input.idempotencyKey.length>200))throw new Error('invalid_answer_quality_request');
   await assertCapacityAvailable();
   return runtime.withTenant(actor,async(transaction)=>{
    await requireSiteOrTaskConsent(transaction,actor.learnerId,input.consent);
    const ids=(await transaction.query<{id:string}>(`SELECT v.id FROM question_versions v
      JOIN questions q ON q.current_version_id=v.id AND q.workspace_id=v.workspace_id
      JOIN question_sources s ON s.question_version_id=v.id AND s.workspace_id=v.workspace_id
      JOIN document_versions dv ON dv.id=s.document_version_id AND dv.workspace_id=s.workspace_id AND dv.status='ready'
      JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
      WHERE q.workspace_id=$1 AND s.document_version_id=$2 AND q.origin IN ('ai','variant') AND q.status='ready' AND ($3::uuid[] IS NULL OR v.id=ANY($3))
      GROUP BY v.id ORDER BY v.id`,[actor.workspaceId,input.documentVersionId,input.questionVersionIds??null])).rows.map(row=>row.id);
    if(input.questionVersionIds&&ids.length!==new Set(input.questionVersionIds).size)throw Error('invalid_answer_quality_request');
    if(!ids.length)throw new Error('answer_quality_empty');
    const fingerprint=createHash('sha256').update(JSON.stringify([input.documentVersionId,...ids])).digest('hex');
    const idempotencyKey=input.idempotencyKey??`answer-review:${input.documentVersionId}:${fingerprint.slice(0,16)}`;
    const candidate=parseJobEnvelope({schemaVersion:1,id:uuidv7(),type:'question.validate',workspaceId:actor.workspaceId,learnerId:actor.learnerId,
     resourceId:input.documentVersionId,idempotencyKey,traceId:uuidv7(),requestedAt:new Date().toISOString(),priority:0,budget:{}});
    const receipt=(await transaction.query<{result:{status:'created'|'replayed';job:Record<string,unknown>}}>(
     'SELECT submit_job_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12) AS result',
     [candidate.id,input.documentVersionId,candidate.type,actor.workspaceId,idempotencyKey,fingerprint,0,JSON.stringify(candidate.budget),1,candidate.traceId,actor.learnerId,candidate.requestedAt])).rows[0]?.result;
    if(!receipt||!['created','replayed'].includes(receipt.status))throw new Error('answer_quality_schedule_failed');
    const row=receipt.job;
    const job=parseJobEnvelope({schemaVersion:row.schema_version,id:row.id,type:row.type,workspaceId:row.workspace_id,learnerId:row.learner_id,
     resourceId:row.resource_id,idempotencyKey:row.idempotency_key,traceId:row.trace_id,requestedAt:new Date(String(row.requested_at)).toISOString(),priority:row.priority,budget:row.budget});
    if(receipt.status==='created')await transaction.query(
     'INSERT INTO answer_quality_requests(job_id,workspace_id,document_version_id,question_version_ids,consented_at) VALUES($1,$2,$3,$4::uuid[],now())',
     [job.id,actor.workspaceId,input.documentVersionId,ids]);
    return {status:receipt.status as 'created'|'replayed',job,questionVersionIds:ids};
   });
  },
  async readLatest(actor:Actor,documentVersionId:string):Promise<{job:JobEnvelope;state:string;questionVersionIds:string[];results:AnswerQualitySummary|null}|undefined>{
   if(!uuid(actor?.workspaceId)||!uuid(actor?.learnerId)||!uuid(documentVersionId))throw new Error('invalid_answer_quality_request');
   return runtime.withTenant(actor,async({query})=>{
    const row=(await query<{job_id:string;question_version_ids:string[];results:AnswerQualitySummary|null;state:string;type:string;workspace_id:string;learner_id:string;resource_id:string;idempotency_key:string;trace_id:string;requested_at:Date;priority:number;budget:Record<string,unknown>}>(
     `SELECT a.job_id,a.question_version_ids,a.results,j.state,j.type,j.workspace_id,j.learner_id,j.resource_id,j.idempotency_key,j.trace_id,j.requested_at,j.priority,j.budget
      FROM answer_quality_requests a JOIN jobs j ON j.id=a.job_id AND j.workspace_id=a.workspace_id
      WHERE a.workspace_id=$1 AND a.document_version_id=$2 ORDER BY a.created_at DESC LIMIT 1`,[actor.workspaceId,documentVersionId])).rows[0];
    if(!row)return undefined;
    return {
     job:parseJobEnvelope({schemaVersion:1,id:row.job_id,type:row.type,workspaceId:row.workspace_id,learnerId:row.learner_id,resourceId:row.resource_id,
      idempotencyKey:row.idempotency_key,traceId:row.trace_id,requestedAt:new Date(row.requested_at).toISOString(),priority:row.priority,budget:row.budget}),
     state:row.state,questionVersionIds:row.question_version_ids,results:row.results,
    };
   });
  },
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
