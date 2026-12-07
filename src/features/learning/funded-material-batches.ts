import type {TenantTransaction} from '@/db/postgres/runtime';
import {mergeUsageEvents,usagePoints,type UsageEvent,type UsageRates,type UsageTotals} from '@/features/energy/usage-v2';
import {QUESTION_OUTPUT_CHARACTERS,sourceAlreadyMetered,sourceUsageEvents} from '@/features/energy/usage-server';
import {buildMaterialBatches,type LearningSource,type MaterialBatchOptions} from './material-batches';

/** Freeze a smaller first batch when the real selected source exceeds the balance. */
export async function buildFundedMaterialBatches(tx:TenantTransaction,preparationId:string,sources:readonly LearningSource[],options:MaterialBatchOptions){
 const plan=buildMaterialBatches(sources,options),first=plan.batches[0];
 if(!first||first.count<=1)return plan;
 const budget=(await tx.query<{data:{usage:UsageTotals;rates:UsageRates;points:number;unlimited:boolean;events:UsageEvent[]}|null}>(
  'SELECT energy_preparation_budget_v2($1) AS data',[preparationId])).rows[0].data;
 if(!budget||budget.unlimited)return plan;
 const tasks=[...new Map(first.sources.flatMap(source=>source.generationItems??[]).map(item=>[item.id,item])).values()].sort((a,b)=>a.ordinal-b.ordinal);
 for(let count=first.count;count>=1;count--){
  const selected=new Set(tasks.slice(0,count).map(task=>task.id));
  const inputs=sourceAlreadyMetered(budget.events)?[]:sourceUsageEvents(first.sources
   .filter(source=>source.generationItems?.some(item=>selected.has(item.id)))
   .map(source=>({id:source.documentVersionId+':'+source.blockId,text:source.sourceQuote})));
  const usage=mergeUsageEvents([...budget.events,...inputs]);
  const estimate={...usage,outputChars:usage.outputChars+count*QUESTION_OUTPUT_CHARACTERS};
  if(usagePoints(estimate,budget.rates,true)<=budget.points){
   return count===first.count?plan:buildMaterialBatches(sources,{...options,firstBatchSize:count});
  }
 }
 // The normal admission path records the missing funds and resumable request.
 return buildMaterialBatches(sources,{...options,firstBatchSize:1});
}
