import {ADAPTIVE_COUNT_MAX,ADAPTIVE_COUNT_MIN} from './adaptive-count';
import {requestedCount,ROUND_TARGET_COUNT,type GenerationIntent} from './generation-intent';
import type {TenantTransaction} from '@/db/postgres/runtime';

// The request and provider contracts both cap original-answer work at eight items.
// Contract-invalid multi-item output is bisected by completeOriginalAnswers, so a
// malformed peer does not force every healthy item back to one-request-per-job.
export const ORIGINAL_ANSWER_BATCH=8;
const ORIGINAL_ANSWER_BATCH_CHARS=3000;
type AnswerOptions={intent:GenerationIntent;count?:number;lengths?:ReadonlyMap<string,number>};

/** Read only the already-persisted originals; long questions need smaller
 * durable jobs so a failed model call does not discard an entire large set. */
export async function originalAnswerLengths(tx:TenantTransaction,ids:readonly string[]){
 if(!ids.length)return new Map<string,number>();
 // Open-ended answers can be much longer than their prompt; reserve room for
 // the response as well as the input without changing the monetary limits.
 const result=await tx.query<{id:string;length:number}>("SELECT v.id, length(v.stem)+length(v.options::text)+CASE WHEN q.type='short_answer' THEN 2000 ELSE 0 END AS length FROM question_versions v JOIN questions q ON q.id=v.question_id WHERE v.id=ANY($1::uuid[])",[ids]);
 return new Map(result.rows.map(row=>[row.id,Number(row.length)]));
}

export function planOriginalAnswerWork(
 missingIds:readonly string[],
 readyCount:number,
 options:AnswerOptions,
){
 const missing=missingIds.filter(Boolean);
 if(options.intent==='coverage'){
  return {targetCount:readyCount+missing.length,batches:chunk(missing,options.lengths)};
 }
 const want=options.intent==='count'
  ?requestedCount(options.intent,options.count)??ADAPTIVE_COUNT_MIN
  :Math.min(ADAPTIVE_COUNT_MAX,Math.max(ADAPTIVE_COUNT_MIN,ROUND_TARGET_COUNT));
 if(readyCount>=want)return {targetCount:readyCount,batches:[] as string[][]};
 const selected=pickEven(missing,Math.min(missing.length,want-readyCount));
 return {targetCount:readyCount+selected.length,batches:chunk(selected,options.lengths)};
}

function chunk(ids:readonly string[],lengths?:ReadonlyMap<string,number>){
 const batches:string[][]=[];
 let batch:string[]=[],chars=0;
 for(const id of ids){const length=Math.max(0,lengths?.get(id)??0);
  if(batch.length&&(batch.length>=ORIGINAL_ANSWER_BATCH||chars+length>ORIGINAL_ANSWER_BATCH_CHARS)){batches.push(batch);batch=[];chars=0;}
  batch.push(id);chars+=length;
 }
 if(batch.length)batches.push(batch);
 return batches;
}

function pickEven<T>(items:readonly T[],n:number):T[]{
 if(n<=0||!items.length)return [];
 if(items.length<=n)return [...items];
 if(n===1)return [items[0]];
 const out:T[]=[];const seen=new Set<number>();
 for(let i=0;i<n;i++){
  const idx=Math.round(i*(items.length-1)/(n-1));
  if(seen.has(idx))continue;seen.add(idx);out.push(items[idx]);
 }
 for(let i=0;i<items.length&&out.length<n;i++){if(!seen.has(i)){seen.add(i);out.push(items[i]);}}
 return out;
}

export function planRemainingOriginalAnswerWork(missingIds:readonly string[],readyCount:number,options:AnswerOptions,batchedIds:ReadonlySet<string>){
 const full=planOriginalAnswerWork(missingIds,readyCount,options);
 return {...full,batches:chunk(full.batches.flat().filter(id=>!batchedIds.has(id)),options.lengths)};
}
