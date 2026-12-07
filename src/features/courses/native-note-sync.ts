import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseArtifact,NoteNode} from './model';
import {noteEditorContent} from './note-content';
import {noteSchema} from './note-schema';

const projection='a.id,a.kind,a.title,a.body,a.version,a.created_at AS "createdAt",a.updated_at AS "updatedAt"';

async function note(tx:TenantTransaction,actor:CourseActor,id:string,write=false):Promise<CourseArtifact>{
 const owner=await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL FOR SHARE',[actor.workspaceId,actor.learnerId]);
 if(!owner.rows.length)throw Error('not_found');
 const value=(await tx.query<CourseArtifact>(`SELECT ${projection} FROM course_artifacts a WHERE a.id=$1 AND a.workspace_id=$2 AND a.learner_id=$3 AND a.kind='note' AND coalesce(a.body->>'noteRole','')<>'organization-preview'${write?' FOR UPDATE OF a':''}`,[id,actor.workspaceId,actor.learnerId])).rows[0];
 if(!value)throw Error('not_found');return value;
}

export function validateNativeNoteContent(content:unknown):asserts content is NoteNode{
 try{
  if(!content||typeof content!=='object'||Array.isArray(content))throw Error('invalid');
  const document=noteSchema.nodeFromJSON(content);if(document.type!==noteSchema.topNodeType)throw Error('invalid');
  document.check();
 }catch{throw Error('invalid_note_content');}
}

export async function readNativeNote(runtime:PostgresRuntime,actor:CourseActor,id:string){
 return runtime.withTenant(actor,async tx=>{
  const current=await note(tx,actor,id);
  if(current.body.noteLayout==='chapters-v1')throw Error('chaptered_note_required');
  return {learnerId:actor.learnerId,note:current,editableContent:noteEditorContent(current.body)};
 });
}

/** Receipt and saved note version are committed together and can be retried exactly. */
export async function saveNativeNote(runtime:PostgresRuntime,actor:CourseActor,input:{id:string;version:number;mutationId:string;content:unknown}){
 if(!Number.isSafeInteger(input.version)||input.version<1||input.version>=2147483647||!/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.mutationId))throw Error('invalid_request');
 validateNativeNoteContent(input.content);
 return runtime.withTenant(actor,async tx=>{
  const current=await note(tx,actor,input.id,true),content=JSON.stringify(input.content);
  if(current.body.noteLayout==='chapters-v1')throw Error('chaptered_note_required');
  const prior=(await tx.query<{version:number;same:boolean}>(`SELECT version,(body->'content'=$5::jsonb AND body->>'contentFormat'='tiptap-markdown-v1') AS same FROM course_artifact_versions WHERE artifact_id=$1 AND workspace_id=$2 AND learner_id=$3 AND native_mutation_id=$4`,[input.id,actor.workspaceId,actor.learnerId,input.mutationId,content])).rows[0];
  if(prior){
   if(prior.version!==input.version+1||!prior.same)throw Error('idempotency_conflict');
   return {learnerId:actor.learnerId,status:'confirmed',savedVersion:prior.version,note:current,editableContent:noteEditorContent(current.body)};
  }
  if(current.version!==input.version)return {learnerId:actor.learnerId,status:'conflict',note:current,editableContent:noteEditorContent(current.body)};
  const saved=(await tx.query<CourseArtifact>(`UPDATE course_artifacts a SET body=jsonb_set(jsonb_set(a.body,'{content}',$4::jsonb,true),'{contentFormat}',to_jsonb('tiptap-markdown-v1'::text),true),version=a.version+1,updated_at=now() WHERE a.id=$1 AND a.workspace_id=$2 AND a.learner_id=$3 AND a.version=$5 AND a.kind='note' RETURNING ${projection}`,[input.id,actor.workspaceId,actor.learnerId,content,input.version])).rows[0];
  if(!saved)throw Error('version_conflict');
  const receipt=await tx.query('UPDATE course_artifact_versions SET native_mutation_id=$5 WHERE artifact_id=$1 AND workspace_id=$2 AND learner_id=$3 AND version=$4 AND native_mutation_id IS NULL RETURNING version',[input.id,actor.workspaceId,actor.learnerId,saved.version,input.mutationId]);
  if(!receipt.rows.length)throw Error('version_conflict');
  return {learnerId:actor.learnerId,status:'confirmed',savedVersion:saved.version,note:saved,editableContent:noteEditorContent(saved.body)};
 });
}
