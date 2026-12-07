export type PreparationState='waiting'|'running'|'complete'|'partial'|'failed'|'paused';
export function batchOutcome(job?:{state:string;error_code?:string;checkpoint?:Record<string,unknown>},taskMode=false):{state:PreparationState;versions:string[];error?:string}{
 const ids=job?.checkpoint?.questionVersionIds;
 const versions=Array.isArray(ids)&&ids.every(id=>typeof id==='string')?ids:[];
 if(!job||['queued','running','cancel_requested'].includes(job.state))return {state:'running',versions,...(job?.error_code?{error:job.error_code}:{})};
 if(taskMode&&['question_generation_validation_failed','question_generation_invalid_output_settled','invalid_output','quality_filtered'].includes(job.error_code??''))return {state:'partial',versions,error:'quality_filtered'};
 if(/outcome_unknown|submission_unknown/.test(job.error_code??''))return {state:'paused',versions,error:job.error_code};
 if(typeof job.checkpoint?.stopReason==='string')return {state:'paused',versions,error:job.checkpoint.stopReason};
 if(['succeeded','partially_succeeded'].includes(job.state)&&Array.isArray(ids)&&ids.length&&ids.every(id=>typeof id==='string'))return {state:job.state==='succeeded'?'complete':'partial',versions:ids};
 return {state:/budget|quota|limit_exceeded|rate_limited|ai_disabled/.test(job.error_code??'')?'paused':'failed',versions,error:job.error_code??'generation_incomplete'};
}

/** At most two automatic refill rounds; paid work still goes through the normal queue. */
export function refillDecision(requested:number,accepted:number,retry:number,error?:string|null):{state:'waiting'|'complete'|'partial';remaining:number}{
 const remaining=Math.max(0,requested-accepted);
 if(!remaining)return {state:'complete',remaining};
 return {state:retry<2&&!/insufficient_grounding|budget|quota|consent|disabled/.test(error??'')?'waiting':'partial',remaining};
}

/** Reaching the end of a queue is distinct from fulfilling its target. */
export function preparationTerminal(ready:number,target:number,capacity:number,error?:string|null,material=true):{state:PreparationState;error:string|null}{
 if(target>0&&ready>=target)return {state:'complete',error:null};
 return {state:ready>0?'partial':'failed',error:error??(!material?'original_answers_review_required':capacity<target?'insufficient_grounding':'quality_filtered')};
}
