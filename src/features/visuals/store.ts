import {currentGenerationLocale} from '@/i18n/generation';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {isEnergyUnlimited} from '@/features/energy/server';
import type {CourseArtifact,CourseSource,NoteNode} from '@/features/courses/model';
import {validateCourseReferences} from '@/features/courses/source-validation';
import {validateAssistantContext,type AssistantContext} from '@/features/courses/assistant-context';
import {noteTarget} from '@/features/courses/note-optimization';
import {noteSchema} from '@/features/courses/note-schema';
import {markdownDocument} from '@/features/courses/note-content';
import {withoutVisuals,type VisualPlan,type VisualRange,type VisualResult,type VisualTarget} from './model';

export type VisualRow={id:string;workspace_id:string;learner_id:string;note_id?:string;note_version?:number;selection_range?:VisualRange;instruction:string;snapshot:{content?:NoteNode;sources:CourseSource[];context?:AssistantContext;question?:string;originQuestion?:string;insertOnComplete?:boolean};plan?:VisualPlan;image_key?:string;inserted_version?:number;checkpoint:{pending?:'plan'|'image';imageData?:string;imageReceipt?:unknown};state:string;error?:string;attempt:number};
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const validVisualId=(v:unknown):v is string=>typeof v==='string'&&idPattern.test(v);
export function visualProjection(row:VisualRow):VisualResult{return {id:row.id,workspaceId:row.workspace_id,noteId:row.note_id,version:row.note_version,range:row.selection_range,state:row.state,error:row.error,plan:row.plan,hasImage:!!row.image_key,inserted:!!row.inserted_version,insertedVersion:row.inserted_version,canResume:row.state==='failed'&&row.attempt<3&&!!(row.checkpoint.imageData||row.image_key)&&!row.checkpoint.pending,learnerId:row.learner_id,instruction:row.instruction};}
export async function readVisual(tx:TenantTransaction,learnerId:string,id:string){
 const row=(await tx.query<VisualRow>('SELECT v.*,j.state,j.error,j.attempt FROM learning_visuals v JOIN course_jobs j ON j.id=v.id WHERE v.id=$1 AND v.learner_id=$2',[id,learnerId])).rows[0];if(!row)throw Error('not_found');
 await validateCourseReferences(tx,{learnerId,workspaceId:row.workspace_id},row.snapshot.sources,row.snapshot.context);
 return row;
}
export function createVisualStore(runtime:PostgresRuntime){return {
 read:(learnerId:string,id:string)=>runtime.withTenant({learnerId},tx=>readVisual(tx,learnerId,id)),
 async latest(learnerId:string,target:VisualTarget){return runtime.withTenant({learnerId},async tx=>{
  const {noteId,workspaceId,range,question}=target;
  if(noteId&&!validVisualId(noteId)||workspaceId&&!validVisualId(workspaceId)||range&&(!noteId||!Number.isSafeInteger(range.from)||!Number.isSafeInteger(range.to)||range.from>=range.to)||!noteId&&(!question?.trim()||question.length>12000))throw Error('invalid_request');
  const context=!noteId&&workspaceId?await validateAssistantContext(tx,{learnerId,workspaceId},target.context):undefined;
  const lookupContext=context?.kind==='selection'?{kind:context.kind,noteId:context.noteId,quote:context.quote}:context;
  const row=(await tx.query<{id:string}>("SELECT id FROM learning_visuals WHERE learner_id=$1 AND ($2::uuid IS NULL OR workspace_id=$2) AND (($3::uuid IS NOT NULL AND note_id=$3 AND selection_range IS NOT DISTINCT FROM $4::jsonb) OR ($3::uuid IS NULL AND note_id IS NULL AND coalesce(snapshot->>'originQuestion',instruction)=$5 AND (CASE WHEN snapshot->'context'->>'kind'='selection' THEN (snapshot->'context')-'version'::text-'range'::text ELSE snapshot->'context' END) IS NOT DISTINCT FROM $6::jsonb)) ORDER BY created_at DESC,id DESC LIMIT 1",[learnerId,workspaceId??null,noteId??null,range?JSON.stringify(range):null,question??null,lookupContext?JSON.stringify(lookupContext):null])).rows[0];return row?visualProjection(await readVisual(tx,learnerId,row.id)):null;
 });},
 async schedule(learnerId:string,target:VisualTarget,instruction:string,key:string,parentId?:string){
  if(!instruction.trim()||instruction.length>4000||!key||key.length>200||target.workspaceId&&!validVisualId(target.workspaceId)||target.noteId&&!validVisualId(target.noteId)||parentId&&!validVisualId(parentId))throw Error('invalid_request');
  return runtime.withTenant({learnerId},async tx=>{
   await requireSiteOrTaskConsent(tx,learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+learnerId]);
   // Recover the exact submission even when its source has since changed.
   const previous=(await tx.query<{id:string;input_hash:string}>('SELECT id,input_hash FROM course_jobs WHERE learner_id=$1 AND request_key=$2',[learnerId,'visual:'+key])).rows[0];
   const hash=createHash('sha256').update(JSON.stringify({target,instruction,parentId,...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {})})).digest('hex');
   if(previous){if(previous.input_hash!==hash)throw Error('idempotency_conflict');return visualProjection(await readVisual(tx,learnerId,previous.id));}
   let workspaceId=target.workspaceId,noteId=target.noteId,version=target.version,range=target.range;
   let snapshot:VisualRow['snapshot'];
   if(parentId){const parent=await readVisual(tx,learnerId,parentId);workspaceId=parent.workspace_id;noteId=parent.note_id;version=parent.inserted_version??parent.note_version;range=parent.selection_range;snapshot={...parent.snapshot,question:JSON.stringify({previous:parent.plan,request:instruction})};}
   else if(noteId){
    const note=(await tx.query<CourseArtifact&{workspace_id:string}>("SELECT * FROM course_artifacts WHERE id=$1 AND learner_id=$2 AND kind='note' AND coalesce(body->>'noteRole','')<>'organization-preview' FOR SHARE",[noteId,learnerId])).rows[0];
    if(!note||workspaceId!==note.workspace_id)throw Error('not_found');if(note.version!==version)throw Error('version_conflict');
    if(range&&(!Number.isSafeInteger(range.from)||!Number.isSafeInteger(range.to)))throw Error('invalid_request');
    if(target.context?.kind==='selection'){
     const context=await validateAssistantContext(tx,{workspaceId,learnerId},target.context);
     if(context.kind!=='selection'||context.noteId!==noteId||context.version!==version||!context.range||!range||context.range.from!==range.from||context.range.to!==range.to)throw Error('invalid_request');
    }
    const selected=noteTarget(note.body.content as NoteNode,range);
    const context=typeof note.body.sessionId==='string'?{kind:'classroom' as const,classroomId:note.body.sessionId}:undefined;
    snapshot={content:withoutVisuals(selected.content),sources:(note.body.sources??[]) as CourseSource[],context,question:target.question};
   }else{
    if(!target.question?.trim()||target.question.length>12000)throw Error('invalid_request');
    const sources:CourseSource[]=[];let context:AssistantContext|undefined;
    if(workspaceId){
     const actor={workspaceId,learnerId};context=await validateAssistantContext(tx,actor,target.context);

    }
    snapshot={sources,context,question:target.question,originQuestion:target.question,...(context?.kind==='selection'?{content:markdownDocument(context.quote)}:{})};
   }
   if(noteId)snapshot={...snapshot,insertOnComplete:true};
   if(!workspaceId){
    // A private workspace per general visual stays out of the course directory and shares deletion rules.
    workspaceId=uuidv7();await tx.query("INSERT INTO workspaces(id,slug,title,created_by_learner_id,visibility,classroom_storage) VALUES($1,$2,'学习图解',$3,'private',true)",[workspaceId,'visual-'+workspaceId,learnerId]);await tx.query("INSERT INTO workspace_members(workspace_id,learner_id,role) VALUES($1,$2,'owner')",[workspaceId,learnerId]);
   }
   if(!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL AND course_archived_at IS NULL',[workspaceId,learnerId])).rows.length)throw Error('not_found');
   await validateCourseReferences(tx,{workspaceId,learnerId},snapshot.sources,snapshot.context);
   if(JSON.stringify(snapshot).length>60000)throw Error('visual_too_large');
   const count=(await tx.query<{active:number;daily:number}>("SELECT count(*) FILTER(WHERE state IN('queued','running'))::int AS active,count(*)::int AS daily FROM course_jobs WHERE learner_id=$1 AND created_at>=date_trunc('day',now())",[learnerId])).rows[0];if(count.active>=3||!await isEnergyUnlimited(tx)&&count.daily>=30)throw Error('course_quota_exceeded');
   const id=uuidv7();await tx.query("INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6)",[id,workspaceId,learnerId,JSON.stringify({mode:'visualize',visualId:id}),hash,'visual:'+key]);
   await tx.query('INSERT INTO learning_visuals(id,workspace_id,learner_id,note_id,note_version,selection_range,instruction,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,workspaceId,learnerId,noteId??null,version??null,range?JSON.stringify(range):null,instruction,JSON.stringify(snapshot)]);
   await tx.query("SELECT energy_work_begin_v1('course',$1)",[id]);
   return visualProjection(await readVisual(tx,learnerId,id));
  });
 },
 async insert(learnerId:string,id:string){return runtime.withTenant({learnerId},async tx=>{
  return insertVisualIntoNote(tx,learnerId,id);
 });},
};}

/** One insertion path for completed background work, recovery and explicit legacy insertion. */
export async function insertVisualIntoNote(tx:TenantTransaction,learnerId:string,id:string){
  const visual=await readVisual(tx,learnerId,id);if(!visual.note_id||visual.state!=='complete'||!visual.plan||!visual.image_key)throw Error('visual_not_ready');
  await tx.query('SELECT id FROM learning_visuals WHERE id=$1 FOR UPDATE',[id]);
  const current=await readVisual(tx,learnerId,id);
  const note=(await tx.query<CourseArtifact>("SELECT id,kind,title,body,version,created_at AS \"createdAt\",updated_at AS \"updatedAt\" FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='note' FOR UPDATE",[visual.note_id,visual.workspace_id,learnerId])).rows[0];
  if(!note)throw Error('not_found');if(current.inserted_version)return note;
  if(note.version!==visual.note_version){
   // Notebook initialization and presentation saves do not move a frozen text range.
   const unchanged=await tx.query("SELECT 1 FROM course_artifact_versions WHERE artifact_id=$1 AND workspace_id=$2 AND learner_id=$3 AND version=$4 AND body->'content'=$5::jsonb",[note.id,visual.workspace_id,learnerId,visual.note_version,JSON.stringify(note.body.content)]);
   if(!unchanged.rows.length)throw Error('version_conflict');
  }
  const doc=noteSchema.nodeFromJSON(note.body.content as NoteNode);doc.check();
  let at=doc.content.size;
  if(visual.selection_range){const end=doc.resolve(visual.selection_range.to);at=end.depth?end.after(1):end.pos;}
  const {Transform}=await import('@tiptap/pm/transform');
  const node=noteSchema.nodes.learningVisual.create({id,title:visual.plan.title,caption:visual.plan.caption});
  const content=new Transform(doc).insert(at,node).doc.toJSON();
  const saved=(await tx.query<CourseArtifact>('UPDATE course_artifacts SET body=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING id,kind,title,body,version,created_at AS "createdAt",updated_at AS "updatedAt"',[note.id,JSON.stringify({...note.body,content,contentFormat:'tiptap-markdown-v1'})])).rows[0];
  await tx.query('UPDATE learning_visuals SET inserted_version=$2 WHERE id=$1',[id,saved.version]);return saved;
}

export async function finishVisualInNote(tx:TenantTransaction,learnerId:string,id:string,lease:string){
 const visual=await readVisual(tx,learnerId,id);
 const updated=await tx.query("UPDATE course_jobs SET state='complete',result=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() RETURNING id",[id,lease]);if(!updated.rows.length)throw Error('job_cancelled');
 if(visual.note_id&&visual.snapshot.insertOnComplete){
  try{await insertVisualIntoNote(tx,learnerId,id);}catch(error){if(!(error instanceof Error)||error.message!=='version_conflict')throw error;await tx.query("UPDATE learning_visuals SET checkpoint=checkpoint||'{\"insertError\":\"version_conflict\"}'::jsonb WHERE id=$1",[id]);}
 }
}
