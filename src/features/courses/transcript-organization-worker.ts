import {withGenerationLocale} from '@/i18n/generation';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {currentUsageWork,prepareTextOutput,requireEnergyQuantity} from '@/features/energy/server';
import {billUsageEvents,usagePublication,deliveredText} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import type {CourseActor} from './store';
import {durableTeacherCall} from './durable-teacher-call';
import {transcriptOrganizationContent} from './transcript-organization-content';
import {publishTranscriptOrganization,type EditRow} from './transcript-organization-store';
import {TRANSCRIPT_ORGANIZATION_SYSTEM,TRANSCRIPT_ORGANIZATION_SCHEMA} from './transcript-organization-contract';
async function processTranscriptOrganizationInSourceLanguage(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string},live:()=>Promise<unknown>,signal?:AbortSignal,answer?:NonNullable<ReturnType<typeof createMiniMaxTeacher>>['answer']){
 const edits=(await runtime.withTenant(actor,tx=>tx.query<EditRow>('SELECT id,state,snapshot FROM course_transcript_edits WHERE job_id=$1 ORDER BY created_at,id',[job.id]))).rows;
 let processed=0;
 for(const edit of edits){
  const texts=edit.snapshot.inputTexts??edit.snapshot.slices.map(s=>s.text);processed+=texts.join('').length;
  if(!['queued','generating'].includes(edit.state))continue;
  try{
   await live();await requireEnergyQuantity(Math.max(10,Math.ceil(processed/1000)));
   const desired=Math.min(48000,Math.max(2000,texts.join('').length*2));
   const budget=await prepareTextOutput(texts,desired,desired);
   const model=createMiniMaxTeacher(process.env,undefined,{feature:'course.notes',maxOutputTokens:budget?.maxOutputTokens??32768,maxReplyChars:budget?.maxReplyChars??desired,timeoutMs:120000,webSearch:false});if(!model&&!answer)throw Error('teacher_unavailable');
   await runtime.withTenant(actor,tx=>tx.query("UPDATE course_transcript_edits SET state='generating',updated_at=now() WHERE id=$1",[edit.id]));
   const system=TRANSCRIPT_ORGANIZATION_SYSTEM+(edit.snapshot.kind==='live'?'\n外层已经显示话题标题，正文直接整理内容，不重复总标题；每段保持简短，定义、例子和讲解分开，适当使用列表，便于边听边读。':'');
   const response=await durableTeacherCall(runtime,actor,'course_jobs',job.id,job.lease_token,'transcript:'+edit.id,()=>(answer??model!.answer)(system,[{role:'user',content:JSON.stringify({transcript:texts.join('\n\n')})}],signal,TRANSCRIPT_ORGANIZATION_SCHEMA));
   const content=transcriptOrganizationContent(response.reply);
   await live();
   await usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
    if(!(await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[edit.snapshot.section.sessionId,actor.workspaceId,actor.learnerId])).rows.length)throw Error('job_cancelled');
    const locked=await tx.query("SELECT id FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token]);if(!locked.rows.length)throw Error('job_cancelled');
    await publishTranscriptOrganization(tx,actor,edit.snapshot.section.sessionId,edit.id,content,{provider:response.provider,model:response.model,usage:response.usage??null});
    const usage=currentUsageWork();if(usage)await billUsageEvents(usage,tx,[{id:'transcript:'+edit.id+':input',dimension:'inputChars',quantity:texts.reduce((n,t)=>n+visibleCharacters(t),0)},{id:'transcript:'+edit.id+':output',dimension:'outputChars',quantity:visibleCharacters(deliveredText(content))}]);
    await tx.query("UPDATE course_jobs SET usage=(SELECT coalesce(jsonb_agg(receipt),'[]'::jsonb) FROM course_transcript_edits WHERE job_id=$1 AND receipt IS NOT NULL),updated_at=now() WHERE id=$1",[job.id]);
   }));
  }catch(error){
   if(signal?.aborted||error instanceof Error&&error.message==='job_cancelled')throw error;
   const code=error instanceof Error?error.message:'';
   const message=code.startsWith('energy_')?'体力不足，已完成的整理已保存。':code==='version_conflict'?'原文已更新，请重新整理。':code==='teacher_generation_uncertain'?'上次生成结果尚未确认，原文和已完成稿件已保留。':'这一小节暂未完成，可重新选择后整理。';
   await runtime.withTenant(actor,tx=>tx.query("UPDATE course_transcript_edits SET state='failed',error=$2,updated_at=now() WHERE id=$1 AND state IN('queued','generating')",[edit.id,message]));
   if(code.startsWith('energy_'))throw error;
  }
 }
 await live();await runtime.withTenant(actor,tx=>tx.query("UPDATE course_jobs SET state='complete',updated_at=now() WHERE id=$1 AND lease_token=$2 AND state='running'",[job.id,job.lease_token]));
}

export function processTranscriptOrganization(...args:Parameters<typeof processTranscriptOrganizationInSourceLanguage>){return withGenerationLocale('zh-CN',()=>processTranscriptOrganizationInSourceLanguage(...args));}
