import {createHash} from 'node:crypto';
import {v5 as uuidv5} from 'uuid';
import type {TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseSource,NoteNode} from './model';
import {noteVisualNodes,type NoteVisualRequest,type NoteVisualRecord} from './note-visual-contract';
import {validateCourseReferences} from './source-validation';

export async function prepareNoteVisuals(tx:TenantTransaction,actor:CourseActor,noteId:string,version:number,content:NoteNode){
 const document=structuredClone(content);let count=0;
 for(const node of noteVisualNodes(document)){
  const request={title:node.attrs?.title,description:node.attrs?.description,sourceIds:node.attrs?.sourceIds};
  const existing=typeof node.attrs?.visualId==='string'&&node.attrs.visualId?(await tx.query<{id:string}>('SELECT id FROM course_note_visuals WHERE id=$1 AND note_id=$2 AND workspace_id=$3 AND learner_id=$4 AND request=$5::jsonb',[node.attrs.visualId,noteId,actor.workspaceId,actor.learnerId,JSON.stringify(request)])).rows[0]:undefined;
  if(!existing&&++count>3){node.type='paragraph';node.content=[{type:'text',text:String(node.attrs?.description??'')}];delete node.attrs;continue;}
  const id=existing?.id??uuidv5(`${version}:${count}:${JSON.stringify(request)}`,noteId);
  node.attrs={...node.attrs,visualId:id,workspaceId:actor.workspaceId};
 }
 return document;
}

/** The parent note is committed independently; child jobs only fill already allocated visual slots. */
export async function enqueueNoteVisuals(tx:TenantTransaction,actor:CourseActor,noteId:string,version:number,content:NoteNode,sources:CourseSource[]){
 const allowed=new Set(sources.map(s=>s.id));
 for(const node of noteVisualNodes(content)){
  const id=String(node.attrs?.visualId??'');if(!id)continue;
  const request:NoteVisualRequest={title:String(node.attrs?.title??''),description:String(node.attrs?.description??''),sourceIds:node.attrs?.sourceIds as string[]};
  if(!request.title||!request.description||!Array.isArray(request.sourceIds)||!request.sourceIds.length||request.sourceIds.some(id=>!allowed.has(id)))throw Error('source_citation_invalid');
  const inserted=await tx.query(`INSERT INTO course_note_visuals(id,note_id,workspace_id,learner_id,note_version,request) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING RETURNING id`,[id,noteId,actor.workspaceId,actor.learnerId,version,JSON.stringify(request)]);
  if(!inserted.rows.length)continue;
  const input={mode:'note-visual',visualId:id,noteId,version};
  await tx.query(`INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6)`,[id,actor.workspaceId,actor.learnerId,JSON.stringify(input),createHash('sha256').update(JSON.stringify(input)).digest('hex'),'note-visual:'+id]);
  await tx.query('UPDATE course_note_visuals SET job_id=$1 WHERE id=$1',[id]);
 }
}

export async function readNoteVisual(tx:TenantTransaction,actor:CourseActor,id:string):Promise<NoteVisualRecord>{
 const row=(await tx.query<NoteVisualRecord&{sources:CourseSource[];sessionId?:string}>(`SELECT v.id,v.note_id AS "noteId",v.note_version AS "noteVersion",v.request,v.definition,v.static_svg AS "staticSvg",j.state,h.body->'sources' AS sources,h.body->>'sessionId' AS "sessionId" FROM course_note_visuals v JOIN course_artifacts a ON a.id=v.note_id JOIN course_artifact_versions h ON h.artifact_id=v.note_id AND h.version=v.note_version JOIN course_jobs j ON j.id=v.job_id JOIN workspaces w ON w.id=v.workspace_id WHERE v.id=$1 AND v.workspace_id=$2 AND v.learner_id=$3 AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL`,[id,actor.workspaceId,actor.learnerId])).rows[0];
 if(!row)throw Error('not_found');
 const sources=(row.sources??[]).filter(s=>row.request.sourceIds.includes(s.id));
 if(new Set(sources.map(source=>source.id)).size!==new Set(row.request.sourceIds).size)throw Error('sources_not_ready');
 await validateCourseReferences(tx,actor,sources,row.sessionId?{kind:'classroom',classroomId:row.sessionId}:undefined);
 const {sources:_sources,sessionId:_sessionId,...value}=row;void _sources;void _sessionId;return value;
}
