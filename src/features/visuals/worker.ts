import {currentGenerationLocale} from '@/i18n/generation';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from '@/features/courses/store';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {providerEnvironment} from '@/features/ai/provider-settings';
import {legacyModelCost} from '@/features/ai/legacy-model-cost';
import {readAiControl} from '@/features/ai/ai-control';
import {capacityFetch} from '@/features/capacity/provider-fetch';
import {putCourseMedia} from '@/features/courses/media-storage';
import {retrieveAssistantSources} from '@/features/courses/semantic-sources';
import {readVisual,finishVisualInNote} from './store';
import {parseVisualPlan,VISUAL_PLAN_SCHEMA,VISUAL_PROMPT} from './model';
import {generateMiniMaxImage,VisualProviderError} from './minimax';

export async function processLearningVisual(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string},live:()=>Promise<unknown>,signal?:AbortSignal){
 const env=providerEnvironment(process.env);
 readAiControl('learning.visualize',4096,120000);
 let visual=await runtime.withTenant(actor,tx=>readVisual(tx,actor.learnerId,job.id));
 if(!visual.image_key&&!visual.checkpoint.imageData&&!env.MINIMAX_IMAGE_API_KEY?.trim()&&!env.MINIMAX_API_KEY?.trim())throw Error('visual_not_configured');
 const reserve=(stage:string)=>runtime.withTenant(actor,tx=>tx.query('SELECT reserve_visual_cost_v1($1,$2,$3)',[job.id,job.lease_token,stage]));
 const record=async(stage:string,cost:string|null,receipt:unknown,patch:Record<string,unknown>)=>{
  // Cost audit must survive cancellation or deletion blocking the content write.
  await runtime.withTenant(actor,tx=>tx.query('SELECT finish_visual_cost_v1($1,$2,$3,$4)',[job.id,stage,cost,JSON.stringify(receipt)]));
  return runtime.withTenant(actor,async tx=>{
  await tx.query("UPDATE learning_visuals SET checkpoint=(checkpoint-'pending')||$2::jsonb WHERE id=$1",[job.id,JSON.stringify(patch)]);
  await tx.query("UPDATE course_jobs SET usage=coalesce(usage,'[]'::jsonb)||$2::jsonb WHERE id=$1",[job.id,JSON.stringify([receipt])]);
 });};
 if(visual.checkpoint.pending)throw Error('visual_receipt_unknown');
 if(!visual.plan&&!visual.snapshot.content&&visual.snapshot.context&&!visual.snapshot.sources.length){
  const retrieved=await retrieveAssistantSources(runtime,actor,visual.snapshot.context,visual.snapshot.question??visual.instruction,{source:'course',id:job.id},{signal});
  if(!retrieved.sources.length)throw Error('sources_not_ready');
  visual.snapshot={...visual.snapshot,sources:retrieved.sources};
  await live();await runtime.withTenant(actor,tx=>tx.query('UPDATE learning_visuals SET snapshot=$2 WHERE id=$1',[job.id,JSON.stringify(visual.snapshot)]));
 }
 if(!visual.plan){
  const teacher=createMiniMaxTeacher(env,undefined,{feature:'learning.visualize',maxOutputTokens:4096,maxReplyChars:14000,timeoutMs:120000,webSearch:false});if(!teacher)throw Error('teacher_unavailable');
  await live();await reserve('plan');
  const response=await teacher.answer(currentGenerationLocale() !== "zh-CN" ? VISUAL_PROMPT.replace("简短中文标题", "简短标题").replace("60至160个中文字", "简洁、完整的说明").replace("中文说明放caption", "目标语言说明放caption") : VISUAL_PROMPT,[{role:'user',content:JSON.stringify({instruction:visual.instruction,...visual.snapshot})}],signal,VISUAL_PLAN_SCHEMA);
  const cost=legacyModelCost({...response.usage as object,provider:response.provider,model:response.model},env);
  // Preserve the completed paid response before parsing; malformed output is not retried for free.
  await record('plan',(cost.fen===null?null:(cost.fen/100).toFixed(6)),{provider:response.provider,model:response.model,usage:response.usage,cost:(cost.fen===null?null:(cost.fen/100).toFixed(6)),currency:'CNY',basis:'rate_calculated'},{planResponse:response.reply});
  const plan=parseVisualPlan(JSON.parse(response.reply));
  await runtime.withTenant(actor,tx=>tx.query('UPDATE learning_visuals SET plan=$2 WHERE id=$1',[job.id,JSON.stringify(plan)]));
  visual={...visual,plan,checkpoint:{}};
 }
 if(visual.plan!.kind==='image'&&!visual.image_key){
  let encoded=visual.checkpoint.imageData;
  if(!encoded){
   if(!env.MINIMAX_IMAGE_API_KEY?.trim()&&!env.MINIMAX_API_KEY?.trim())throw Error('visual_not_configured');
   await live();await reserve('image');
   try{
    const generated=await generateMiniMaxImage(visual.plan!.description,env,capacityFetch('minimax'),signal);
    const {bytes,...receipt}=generated;encoded=bytes.toString('base64');
    await record('image',generated.cost,receipt,{imageData:encoded,imageReceipt:receipt});
   }catch(error){
    if(error instanceof VisualProviderError&&!error.sent){await record('image','0.000000',{provider:'minimax',model:'image-01',cost:'0.000000',currency:'CNY',images:0,status:'rejected',requestId:error.requestId},{});}
    throw error;
   }
  }
  await live();const key=`course-media/${actor.workspaceId}/${job.id}/visual.png`;
  await putCourseMedia(key,Buffer.from(encoded,'base64'),'image/png');
  await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_visuals SET image_key=$2,checkpoint=checkpoint-'imageData' WHERE id=$1",[job.id,key]));
 }
 await live();await runtime.withTenant(actor,tx=>finishVisualInNote(tx,actor.learnerId,job.id,job.lease_token));
}
