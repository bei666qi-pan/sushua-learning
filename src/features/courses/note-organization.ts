import {prepareNoteVisuals,enqueueNoteVisuals} from './note-visual-store';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {candidateBody} from './notebook-model';
import {ownNotebookCourse} from './notebook-store';
import type {CourseActor} from './store';
import type {CourseArtifact,CourseSource,NoteNode} from './model';
import {validateCourseReferences} from './source-validation';
import {appliedNoteVersion,type NoteOptimizationView} from './note-optimization-contract';
import {noteTarget,replaceNoteTarget,type NoteRange} from './note-optimization';

export async function readNoteOptimization(runtime:PostgresRuntime,actor:CourseActor,noteId:string):Promise<NoteOptimizationView>{
 return runtime.withTenant(actor,async tx=>{
  await ownNotebookCourse(tx,actor);
  const note=(await tx.query<CourseArtifact>(`SELECT id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='note' AND coalesce(body->>'noteRole','')<>'organization-preview'`,[noteId,actor.workspaceId,actor.learnerId])).rows[0];
  if(!note)throw Error('not_found');
  const previews=(await tx.query<CourseArtifact>(`SELECT id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts WHERE workspace_id=$1 AND learner_id=$2 AND kind='note' AND body->>'noteRole'='organization-preview' AND body->>'targetNoteId'=$3 ORDER BY created_at DESC LIMIT 24`,[actor.workspaceId,actor.learnerId,noteId])).rows;
  const jobs=(await tx.query<NoteOptimizationView['jobs'][number]>(`SELECT id,kind,state,error,result,created_at AS "createdAt",coalesce(input->>'instruction','优化排版并润色表达') AS instruction,input->'range' AS range,input->>'parentCandidateId' AS "parentCandidateId" FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND kind='note' AND input->>'mode'='reorganize' AND input->>'noteId'=$3 ORDER BY created_at DESC LIMIT 24`,[actor.workspaceId,actor.learnerId,noteId])).rows;
  return {note,previews,jobs};
 });
}

export async function applyNoteCandidate(runtime:PostgresRuntime,actor:CourseActor,id:string,action:'apply'|'discard') {
 return runtime.withTenant(actor,tx=>applyNoteCandidateInTransaction(tx,actor,id,action));
}
export async function applyNoteCandidateInTransaction(tx:TenantTransaction,actor:CourseActor,id:string,action:'apply'|'discard') {
  await ownNotebookCourse(tx,actor);
  const candidate=(await tx.query<CourseArtifact>('SELECT id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind=\'note\' FOR UPDATE',[id,actor.workspaceId,actor.learnerId])).rows[0];
  if(!candidate||candidate.body.noteRole!=='organization-preview')throw Error('not_found');
  if(action==='discard'){
   if(candidate.body.previewState==='applied')throw Error('version_conflict');
   if(candidate.body.previewState==='discarded')return {saved:true};
   await tx.query("UPDATE course_artifacts SET body=jsonb_set(body,'{previewState}','\"discarded\"'),version=version+1,updated_at=now() WHERE id=$1",[id]);return {saved:true};
  }
  const original=(await tx.query<CourseArtifact>('SELECT id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind=\'note\' FOR UPDATE',[candidate.body.targetNoteId,actor.workspaceId,actor.learnerId])).rows[0];
  if(!original)throw Error('not_found');
  if(candidate.body.previewState==='applied')return original;
  if(candidate.body.previewState!=='pending'||candidate.body.partial===true||original.version!==candidate.body.targetVersion)throw Error('version_conflict');
  if(candidate.body.optimizationVersion===1){
   const job=(await tx.query<{state:string}>('SELECT state FROM course_jobs WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[id,actor.workspaceId,actor.learnerId])).rows[0];
   if(job?.state!=='complete'||(candidate.body.optimizationCheckpoint as {pending?:string}|undefined)?.pending)throw Error('version_conflict');
  }
  if(candidate.body.targetNotebookVersion!==undefined){
   const notebook=(await tx.query<{version:number}>('SELECT version FROM course_notebooks WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[original.body.notebookId,actor.workspaceId,actor.learnerId])).rows[0];
   if(!notebook||notebook.version!==candidate.body.targetNotebookVersion)throw Error('version_conflict');
  }
  const references=(candidate.body.sources??original.body.sources??[]) as CourseSource[];
  const sourceIds=new Set(references.map(source=>source.id));
  function checkEvidence(node:NoteNode){if(node.type==='sourceCitation'&&!sourceIds.has(String(node.attrs?.id)))throw Error('source_citation_invalid');for(const child of node.content??[])checkEvidence(child);}
  checkEvidence(candidate.body.content as NoteNode);
  await validateCourseReferences(tx,actor,references,typeof original.body.sessionId==='string'?{kind:'classroom',classroomId:original.body.sessionId}:undefined);
  const body=candidateBody(original.body,candidate.body);
  if(candidate.body.selectionRange){
   const range=candidate.body.selectionRange as NoteRange;
   const target=noteTarget(candidate.body.content as NoteNode,range);
   body.content=replaceNoteTarget(candidate.body.content as NoteNode,target,noteTarget(body.content as NoteNode,range).content);
  }
  body.content=await prepareNoteVisuals(tx,actor,original.id,original.version+1,body.content as NoteNode);
  const saved=(await tx.query<CourseArtifact>(`UPDATE course_artifacts SET body=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt"`,[original.id,JSON.stringify(body)])).rows[0];
  await tx.query("UPDATE course_artifacts SET body=body||jsonb_build_object('previewState','applied','appliedVersion',$2::int),version=version+1,updated_at=now() WHERE id=$1",[id,saved.version]);
  await enqueueNoteVisuals(tx,actor,saved.id,saved.version,saved.body.content as NoteNode,references);
  return saved;
}

export async function undoNoteOptimization(runtime:PostgresRuntime,actor:CourseActor,id:string,version:number){
 return runtime.withTenant(actor,async tx=>{
  await ownNotebookCourse(tx,actor);
  const candidate=(await tx.query<CourseArtifact>("SELECT id,body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND body->>'noteRole'='organization-preview' FOR UPDATE",[id,actor.workspaceId,actor.learnerId])).rows[0];
  if(!candidate)throw Error('not_found');
  const note=(await tx.query<CourseArtifact>(`SELECT id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt" FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='note' FOR UPDATE`,[candidate.body.targetNoteId,actor.workspaceId,actor.learnerId])).rows[0];
  if(!note)throw Error('not_found');
  if(candidate.body.previewState==='undone')return note;
  if(appliedNoteVersion(candidate)!==version||note.version!==version)throw Error('version_conflict');
  const previous=(await tx.query<{body:Record<string,unknown>}>('SELECT body FROM course_artifact_versions WHERE artifact_id=$1 AND workspace_id=$2 AND learner_id=$3 AND version=$4',[note.id,actor.workspaceId,actor.learnerId,candidate.body.targetVersion])).rows[0];
  if(!previous)throw Error('not_found');
  await validateCourseReferences(tx,actor,(previous.body.sources??[]) as CourseSource[],typeof previous.body.sessionId==='string'?{kind:'classroom',classroomId:previous.body.sessionId}:undefined);
  const saved=(await tx.query<CourseArtifact>('UPDATE course_artifacts SET body=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt"',[note.id,JSON.stringify(previous.body)])).rows[0];
  await tx.query("UPDATE course_artifacts SET body=body||jsonb_build_object('previewState','undone','undoneVersion',$2::int),version=version+1,updated_at=now() WHERE id=$1",[id,saved.version]);
  return saved;
 });
}
