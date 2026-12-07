import {validate as uuidValid} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import type {CourseActor} from './store';
import type {NoteNode} from './model';
import {readNoteDraft,noteDraftEvents} from './note-stream';
import {readNoteVisual} from './note-visual-store';
import {noteVisualNodes} from './note-visual-contract';

export async function noteGenerationRoute(request:Request,runtime:PostgresRuntime,actor:CourseActor,resource:string){
 const parts=resource.split('/');
 if(parts[0]==='note-generations'){
  const kind=parts[1],id=parts[2];
  if(request.method!=='GET'||!['job','section'].includes(kind)||!uuidValid(id)||parts.length>4||parts[3]&&parts[3]!=='events')throw Error('invalid_request');
  const versions:Record<number,number>={};
  const read=async()=>{const value=await readNoteDraft(runtime,actor,kind as 'job'|'section',id,versions);for(const part of value.parts)versions[part.part]=part.revision;return value;};
  return parts[3]==='events'?noteDraftEvents(request,read):read();
 }
 const id=parts[1];if(parts[0]!=='note-visuals'||!uuidValid(id)||parts.length!==2)throw Error('invalid_request');
 return runtime.withTenant(actor,async tx=>{
  const visual=await readNoteVisual(tx,actor,id);
  if(request.method==='GET')return visual;
  if(request.method!=='POST')throw Error('invalid_request');
  const retryKey=request.headers.get('idempotency-key');if(retryKey&&!uuidValid(retryKey))throw Error('invalid_request');
  await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
  const row=(await tx.query<{version:number;body:{content:NoteNode};archived:boolean}>(`SELECT a.version,a.body,w.course_archived_at IS NOT NULL AS archived FROM course_artifacts a JOIN workspaces w ON w.id=a.workspace_id WHERE a.id=$1 FOR UPDATE OF a`,[visual.noteId])).rows[0];
  if(!row||row.archived||!noteVisualNodes(row.body.content).some(n=>n.attrs?.visualId===id))throw Error('version_conflict');
  const job=(await tx.query<{state:string;note_checkpoint:{pending?:boolean;response?:{reply?:unknown};rejectedReceipts?:unknown[];unknownReceipts?:unknown[];retryKey?:string}}>('SELECT state,note_checkpoint FROM course_jobs WHERE id=$1 FOR UPDATE',[id])).rows[0];
  if(retryKey&&job.note_checkpoint.retryKey===retryKey)return visual;
  if(['queued','running'].includes(job.state))return visual;
  let reuse=false;
  if(job.state==='failed'&&typeof job.note_checkpoint.response?.reply==='string'){
   try{await (await import('./note-visual-render')).renderNoteVisual(job.note_checkpoint.response.reply,visual.request);reuse=true;}catch{/* A rejected response still requires an explicit new generation. */}
  }
  const {unknownReceipts:history=[],...attempt}=job.note_checkpoint;
  const unknownReceipts=[...history,...(attempt.pending?[{...attempt,supersededAt:new Date().toISOString()}]:[])];
  const checkpoint={...(reuse?job.note_checkpoint:{rejectedReceipts:[...(attempt.rejectedReceipts??[]),...(attempt.response?[attempt.response]:[])]}),...(unknownReceipts.length?{unknownReceipts}:{}),...(retryKey?{retryKey}:{})};
  await tx.query("UPDATE course_jobs SET state='queued',note_checkpoint=$2,error=NULL,error_code=NULL,lease_token=NULL,run_after=now(),updated_at=now() WHERE id=$1",[id,JSON.stringify(checkpoint)]);
  if(!reuse)await tx.query('UPDATE course_note_visuals SET note_version=$2,updated_at=now() WHERE id=$1',[id,row.version]);
  return {...visual,state:'queued',noteVersion:reuse?visual.noteVersion:row.version};
 });
}
