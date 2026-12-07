import {streamNoteAnswer} from './note-stream';
import {NOTE_VISUAL_INSTRUCTION} from './note-visual-contract';
import {prepareTextOutput,requireEnergyQuantity} from '@/features/energy/server';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {generatedMarkdownDocument,mapNoteProse,protectBareVisualRequests,protectSourceNumericPowers} from './note-content';
import type {CourseSource} from './model';
import type {CourseActor} from './store';
import {parseNoteSettings} from './progressive-model';
import {runMaterialSummary,safeSummarySources,summaryContentSources,type SummaryCheckpoint} from './material-summary';
import {isFeatureEnabled} from '@/lib/feature-flags';

export async function processMaterialSummary(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;input:Record<string,unknown>;lease_token:string},hooks:{live:()=>Promise<unknown>;publish:(body:Record<string,unknown>,usage:unknown,complete:boolean)=>Promise<unknown>},signal?:AbortSignal){
 if(job.input.noteLayout==='chapters-v1')return (await import('./chaptered-summary-worker')).processChapteredSummary(runtime,actor,job,hooks.live,signal);
 if(isFeatureEnabled('course_chaptered_notes')&&await (await import('./upgrade-summary')).upgradeSummary(runtime,actor,job))return (await import('./chaptered-summary-worker')).processChapteredSummary(runtime,actor,{...job,input:{...job.input,noteLayout:'chapters-v1'}},hooks.live,signal);
 const loaded=await runtime.withTenant(actor,async tx=>{
  const document=(await tx.query<{status:string;parse_coverage:{complete:boolean;skippedPages:number}|null}>(`SELECT v.status,v.parse_coverage FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL)`,[job.input.documentVersionId,actor.workspaceId])).rows[0];
  if(!document)throw Error('sources_not_ready');
  if(document.status!=='ready'){
   const sourceJob=(await tx.query<{state:string}>(`SELECT state FROM jobs WHERE workspace_id=$1 AND ((type='document.parse' AND resource_id=$2) OR (type='file.scan' AND resource_id IN(SELECT id FROM source_assets WHERE document_version_id=$2))) ORDER BY requested_at DESC,id DESC LIMIT 1`,[actor.workspaceId,job.input.documentVersionId])).rows[0];
   if(document.status==='failed'||['failed','dead_lettered','cancelled'].includes(sourceJob?.state??''))throw Error('sources_not_ready');
   throw Error('course_work_pending');
  }
  const sources=(await tx.query<CourseSource>(`SELECT b.id,b.workspace_id AS "workspaceId",coalesce(nullif(b.markdown,''),b.text) AS text,d.filename AS title,b.document_version_id AS "documentVersionId",p.page_number AS page,b.source_start_ms AS "startMs" FROM blocks b JOIN pages p ON p.id=b.page_id JOIN document_versions v ON v.id=b.document_version_id JOIN documents d ON d.id=v.document_id WHERE b.document_version_id=$1 AND b.workspace_id=$2 AND b.deleted_at IS NULL AND coalesce(nullif(b.markdown,''),b.text,'')<>'' ORDER BY p.page_number,b.reading_order,b.id LIMIT 30001`,[job.input.documentVersionId,actor.workspaceId])).rows;
  if(sources.length>30000||sources.reduce((n,s)=>n+s.text.length,0)>2400000)throw Error('material_summary_too_large');
  const checkpoint=(await tx.query<{note_checkpoint:SummaryCheckpoint}>('SELECT note_checkpoint FROM course_jobs WHERE id=$1',[job.id])).rows[0]?.note_checkpoint;
  return {sources,checkpoint,coverage:document.parse_coverage};
 });
 const sources=safeSummarySources(loaded.sources,loaded.coverage);
 let outputBudget={maxOutputTokens:8192,maxReplyChars:24000};
 let processedChars=0;
 const contentSources=loaded.checkpoint?.fingerprint&&loaded.checkpoint.planVersion!==3?sources:summaryContentSources(sources);
 const totalChars=contentSources.reduce((n,s)=>n+s.text.length,0);
 const publishProgress=async(checkpoint:SummaryCheckpoint,totalParts:number,complete=false)=>{
  if(!checkpoint.parts.length)return;
  const usedSources=checkpoint.parts.flatMap(p=>p.sources);
  processedChars=usedSources.reduce((n,s)=>n+s.text.length,0);
  const incomplete=loaded.coverage?.complete===false||sources.length!==loaded.sources.length;
  let offset=0;
  const content=checkpoint.parts.flatMap(part=>{const markdown=mapNoteProse(protectSourceNumericPowers(protectBareVisualRequests(part.markdown,part.sources),part.sources),text=>text.replace(/(?<!\w)\[(\d+)\]/g,(_,id)=>`[${Number(id)+offset}]`));const visualOffset=offset;offset+=part.sources.length;return generatedMarkdownDocument(markdown,usedSources,visualOffset).content??[];});
  await hooks.live();
  await hooks.publish({noteRole:'material-summary',content:{type:'doc',content},contentFormat:'tiptap-markdown-v1',sources:usedSources,sourceVersionIds:[job.input.documentVersionId],sourceTitles:[job.input.title],summaryProgress:{version:1,fingerprint:checkpoint.fingerprint,parts:checkpoint.parts.length,totalParts,generatedNodes:content.length,sourceChars:processedChars,totalChars},coverage:{included:new Set(usedSources.map(s=>s.id)).size,total:loaded.sources.length,processedChars,totalChars,ignoredRepeatedSources:sources.length-contentSources.length,excluded:loaded.sources.length-sources.length,complete:!incomplete&&checkpoint.parts.length===totalParts,...(loaded.coverage?{skippedPages:loaded.coverage.skippedPages}:{})}},[...(checkpoint.rejectedReceipts??[]),...checkpoint.parts.map(p=>p.receipt)],complete);
 };
 const checkpoint=await runMaterialSummary(sources,parseNoteSettings(job.input.noteSettings),loaded.checkpoint,{
  recover:async(part,expected)=>runtime.withTenant(actor,async tx=>{
   const draft=(await tx.query<{state:string;response?:{reply:string};receipt:unknown;sources:CourseSource[]}>('SELECT state,response,receipt,sources FROM course_note_drafts WHERE job_id=$1 AND part=$2',[job.id,part])).rows[0];
   if(draft?.state!=='complete'||!draft.response)return;
   if(JSON.stringify(draft.sources)!==JSON.stringify(expected))throw Error('sources_not_ready');
   return {reply:draft.response.reply,receipt:draft.receipt};
  }),
  reject:async part=>{await hooks.live();await runtime.withTenant(actor,tx=>tx.query("UPDATE course_note_drafts SET state='rejected',revision=revision+1 WHERE job_id=$1 AND part=$2",[job.id,part]));},
  beforePart:async selected=>{await requireEnergyQuantity(Math.max(10,Math.ceil((processedChars+selected.reduce((n,s)=>n+s.text.length,0))/1000)));const budget=await prepareTextOutput(selected.map(s=>s.text));if(budget)outputBudget=budget;},
  progress:publishProgress,
  answer:async(system,prompt,part,selected)=>{await hooks.live();return streamNoteAnswer(runtime,actor,{kind:'job',id:job.id,leaseToken:job.lease_token},part,selected,system+' '+NOTE_VISUAL_INSTRUCTION,prompt,{...outputBudget,timeoutMs:120000,signal});},
  save:async checkpoint=>{await runtime.withTenant(actor,async tx=>{
   const saved=await tx.query(`UPDATE course_jobs SET note_checkpoint=$3::jsonb,usage=$4::jsonb,updated_at=now() WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() RETURNING id`,[job.id,job.lease_token,JSON.stringify(checkpoint),JSON.stringify([...(checkpoint.rejectedReceipts??[]),...checkpoint.parts.map(p=>p.receipt),...(checkpoint.response?[checkpoint.response.receipt]:[])])]);
   if(!saved.rows.length)throw Error('job_cancelled');
  });},
 });
 await publishProgress(checkpoint,checkpoint.parts.length,true);
}
