import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseSource,NoteNode} from './model';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {readNoteVisual} from './note-visual-store';
import {noteVisualNodes} from './note-visual-contract';
import {renderNoteVisual} from './note-visual-render';

import {noteVisualPrompt,noteVisualSchema} from './note-visual-generation';

export async function processNoteVisual(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string;input:Record<string,unknown>},signal?:AbortSignal){
 const live=async(tx:TenantTransaction)=>{if(!(await tx.query("SELECT id FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token])).rows.length)throw Error('job_cancelled');};
 const loaded=await runtime.withTenant(actor,async tx=>{
  await live(tx);const visual=await readNoteVisual(tx,actor,job.id);
  const note=(await tx.query<{body:{content:NoteNode;sources:CourseSource[]};version:number}>('SELECT body,version FROM course_artifacts WHERE id=$1',[visual.noteId])).rows[0];
  if(!note||!noteVisualNodes(note.body.content).some(n=>n.attrs?.visualId===job.id))throw Error('version_conflict');
  const checkpoint=(await tx.query<{note_checkpoint:{pending?:boolean;response?:{reply:string;usage:unknown};rejectedReceipts?:unknown[]}}>('SELECT note_checkpoint FROM course_jobs WHERE id=$1',[job.id])).rows[0].note_checkpoint;
  const snapshot=(await tx.query<{body:{sources:CourseSource[]}}>('SELECT body FROM course_artifact_versions WHERE artifact_id=$1 AND version=$2',[visual.noteId,visual.noteVersion])).rows[0];
  return {visual,sources:snapshot.body.sources.filter(s=>visual.request.sourceIds.includes(s.id)),checkpoint};
 });
 let response=loaded.checkpoint.response;
 if(!response){
  if(loaded.checkpoint.pending)throw Error('note_generation_uncertain');
  const model=createMiniMaxTeacher(process.env,undefined,{feature:'course.notes',maxOutputTokens:6000,maxReplyChars:40000,timeoutMs:120000,webSearch:false});if(!model)throw Error('teacher_unavailable');
  await runtime.withTenant(actor,async tx=>{await live(tx);await tx.query("UPDATE course_jobs SET note_checkpoint=note_checkpoint||'{\"pending\":true}'::jsonb WHERE id=$1",[job.id]);});
  let result:Awaited<ReturnType<typeof model.answer>>;
  try{result=await model.answer(noteVisualPrompt,[{role:'user',content:JSON.stringify({request:loaded.visual.request,sources:loaded.sources})}],signal,noteVisualSchema);}
  catch(error){if(error instanceof Error&&['teacher_rate_limited','teacher_budget_exceeded','teacher_unavailable'].includes(error.message))await runtime.withTenant(actor,async tx=>{await live(tx);await tx.query("UPDATE course_jobs SET note_checkpoint=note_checkpoint-'pending' WHERE id=$1",[job.id]);});throw error;}
  response={reply:result.reply,usage:{provider:result.provider,model:result.model,usage:result.usage??null}};
  await runtime.withTenant(actor,async tx=>{await live(tx);await tx.query("UPDATE course_jobs SET note_checkpoint=(note_checkpoint-'pending')||jsonb_build_object('response',$2::jsonb),usage=$3 WHERE id=$1",[job.id,JSON.stringify(response),JSON.stringify(response!.usage)]);});
 }
 const {definition,svg}=await renderNoteVisual(response.reply,loaded.visual.request);
 await runtime.withTenant(actor,async tx=>{
  await live(tx);await readNoteVisual(tx,actor,job.id);
  const valid=(await tx.query<{body:{content:NoteNode}}>('SELECT body FROM course_artifacts WHERE id=$1 FOR SHARE',[loaded.visual.noteId])).rows[0];if(!valid||!noteVisualNodes(valid.body.content).some(n=>n.attrs?.visualId===job.id))throw Error('version_conflict');
  await tx.query('UPDATE course_note_visuals SET definition=$2,static_svg=$3,updated_at=now() WHERE id=$1',[job.id,JSON.stringify(definition),svg]);
  await tx.query("UPDATE course_jobs SET state='complete',result=$2,updated_at=now() WHERE id=$1",[job.id,loaded.visual.noteId]);
 });
}
