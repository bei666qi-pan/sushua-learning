import {currentUsageWork} from '@/features/energy/server';
import {usagePublication,billQuestionUsage} from '@/features/energy/usage-server';
import { v7 as uuidv7 } from "uuid";
import { createHash } from "node:crypto";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import { validateGroundedQuestionDraft } from "./grounded-question-draft-validator";
type Publication={questionId:string;questionVersionId:string;origin:'ai';version:1};
type Context={jobId:string;expectedAttempt:number;generationId:string};
export function createWorkerAiQuestionPublicationModule(runtime:PostgresRuntime,options:{newId?:()=>string}={}){
 const newId=options.newId??uuidv7;
 async function commit(tx:import('@/db/postgres/runtime').TenantTransaction,input:Context,draft:unknown):Promise<Publication|undefined>{
  const usage=currentUsageWork();if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
  const valid=validateGroundedQuestionDraft(draft);if(!valid.ok)throw Error(`invalid_ai_question_draft:${valid.issues[0].code}`);
  const result=await tx.query<{result:Publication & {skipped?:boolean}}>('SELECT publish_worker_ai_question_v2($1,$2,$3,$4,$5,$6,$7::jsonb) AS result',[input.jobId,input.expectedAttempt,input.generationId,newId(),newId(),hash(draft),JSON.stringify(draft)]);
  const row=result.rows[0]?.result;if(row?.skipped)return undefined;if(!row?.questionVersionId)throw Error('worker_ai_question_publish_failed');if(usage)await billQuestionUsage(usage,tx,row.questionVersionId,draft);return row;
 }
 return {
  async stage(input:Context,result?:unknown):Promise<{result:unknown;generationId:string;auditStatus?:string}|undefined>{
   return runtime.withTenant(currentUsageWork()?.actor??{learnerId:uuidv7()},async tx=>(await tx.query<{saved:{result:unknown;generationId:string;auditStatus?:string}}>('SELECT stage_learning_batch_v2($1,$2,$3,$4::jsonb) AS saved',[input.jobId,input.expectedAttempt,input.generationId,result===undefined?null:JSON.stringify(result)])).rows[0]?.saved);
  },
  async publish(input:Context & {draft:unknown}):Promise<Publication>{
   return usagePublication(currentUsageWork(),()=>runtime.withTenant(currentUsageWork()?.actor??{learnerId:uuidv7()},async tx=>{const result=await commit(tx,input,input.draft);if(!result)throw Error('learning_target_reached');return result;}));
  },
  async publishBatch(input:Context & {drafts:unknown[]}):Promise<Publication[]>{
   return usagePublication(currentUsageWork(),()=>runtime.withTenant(currentUsageWork()?.actor??{learnerId:uuidv7()},async tx=>{
    const results:Publication[]=[];
    for(const draft of input.drafts){const result=await commit(tx,input,draft);if(result)results.push(result);}
    return results;
   }));
  }
 };
}

function hash(value:unknown){return createHash("sha256").update(canonical(value)).digest("hex")} function canonical(value:unknown):string{if(value===null||typeof value==="boolean"||typeof value==="number"||typeof value==="string")return JSON.stringify(value);if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`;if(!value||typeof value!=="object")throw new Error("invalid_ai_question_draft_hash");const record=value as Record<string,unknown>;return `{${Object.keys(record).sort().map(key=>`${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;}
