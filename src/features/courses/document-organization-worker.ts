import {withGenerationLocale} from '@/i18n/generation';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {currentUsageWork,prepareTextOutput,requireEnergyQuantity} from '@/features/energy/server';
import {billUsageEvents,usagePublication,deliveredText} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {durableTeacherCall} from './durable-teacher-call';
import {transcriptOrganizationContent} from './transcript-organization-content';
import {TRANSCRIPT_ORGANIZATION_SYSTEM,TRANSCRIPT_ORGANIZATION_SCHEMA} from './transcript-organization-contract';
import {documentOrganizationParts} from './document-organization-model';
import {publishDocumentOrganization,type DocumentEditRow} from './document-organization-store';
import {markdownDocument} from './note-content';
import type {CourseActor} from './store';
import type {NoteNode} from './model';
const SYSTEM=TRANSCRIPT_ORGANIZATION_SYSTEM.replace('课堂原文编辑','资料原文编辑').replace('输入的转写','输入的原文').replace('把口语整理','把原文整理')+'\n输入为普通文档，保留其原有术语和表达含义；保留 Markdown 公式，不把文档当成口述改写。只整理提供的连续片段，不添加片段之外的总述或结尾。';
async function processDocumentOrganizationInSourceLanguage(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string},live:()=>Promise<unknown>,signal?:AbortSignal,answer?:NonNullable<ReturnType<typeof createMiniMaxTeacher>>['answer']){
 const edit=(await runtime.withTenant(actor,tx=>tx.query<DocumentEditRow>('SELECT id,state,snapshot FROM course_document_edits WHERE job_id=$1',[job.id]))).rows[0];if(!edit)throw Error('job_cancelled');
 if(edit.state==='applied')return;
 const parts=documentOrganizationParts(edit.snapshot.sources),texts=parts.filter(p=>!p.original).flatMap(p=>p.sources.map(s=>s.text)),nodes:NoteNode[]=[];
 let generatedChars=0;
 try{
  await live();await requireEnergyQuantity(Math.max(10,Math.ceil(texts.join('').length/1000)));
  await runtime.withTenant(actor,tx=>tx.query("UPDATE course_document_edits SET state='generating',error=NULL,updated_at=now() WHERE id=$1",[edit.id]));
  for(const [index,part] of parts.entries()){
   await live();
   if(part.original){for(const source of part.sources){if(['image','unknown'].includes(source.blockType??''))nodes.push({type:'paragraph',content:[{type:'text',text:source.text}]});else nodes.push(...markdownDocument(source.text,[]).content??[]);}continue;}
   const desired=Math.min(48000,Math.max(2000,part.sources.reduce((n,s)=>n+s.text.length,0)*2));
   // Hold the entire accumulated delivery; no part is charged before publication.
   await prepareTextOutput(texts,generatedChars+desired,generatedChars+desired);
   const model=createMiniMaxTeacher(process.env,undefined,{feature:'course.notes',maxOutputTokens:Math.min(32768,Math.max(1024,Math.ceil(desired*.9))),maxReplyChars:desired,timeoutMs:120000,webSearch:false});if(!model&&!answer)throw Error('teacher_unavailable');
   const response=await durableTeacherCall(runtime,actor,'course_jobs',job.id,job.lease_token,'document:'+edit.id+':'+index,()=>(answer??model!.answer)(SYSTEM,[{role:'user',content:JSON.stringify({original:part.sources.map(s=>s.text).join('\n\n')})}],signal,TRANSCRIPT_ORGANIZATION_SCHEMA));
   const content=transcriptOrganizationContent(response.reply);nodes.push(...content.content??[]);generatedChars+=visibleCharacters(deliveredText(content));
  }
  const content:NoteNode={type:'doc',content:nodes};await live();
  await usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
   if(!(await tx.query("SELECT id FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token])).rows.length)throw Error('job_cancelled');
   await publishDocumentOrganization(tx,actor,job.id,content);
   const usage=currentUsageWork();if(usage)await billUsageEvents(usage,tx,[{id:'document:'+edit.id+':input',dimension:'inputChars',quantity:texts.reduce((n,t)=>n+visibleCharacters(t),0)},{id:'document:'+edit.id+':output',dimension:'outputChars',quantity:generatedChars}]);
   await tx.query("UPDATE course_jobs SET state='complete',updated_at=now() WHERE id=$1 AND lease_token=$2",[job.id,job.lease_token]);
  }));
 }catch(error){
  if(signal?.aborted||error instanceof Error&&error.message==='job_cancelled')throw error;
  const code=error instanceof Error?error.message:'';
  const message=code.startsWith('energy_')?'体力不足，原始内容和已有整理版已保留。':code==='version_conflict'?'原文已更新，请重新打开后整理。':code==='teacher_generation_uncertain'?'整理结果待确认，原始内容仍可阅读。':'整理暂未完成，原始内容和已有整理版已保留。';
  await runtime.withTenant(actor,tx=>tx.query("UPDATE course_document_edits SET state='failed',error=$2,updated_at=now() WHERE id=$1 AND state<>'applied'",[edit.id,message]));throw error;
 }
}

export function processDocumentOrganization(...args:Parameters<typeof processDocumentOrganizationInSourceLanguage>){return withGenerationLocale('zh-CN',()=>processDocumentOrganizationInSourceLanguage(...args));}
