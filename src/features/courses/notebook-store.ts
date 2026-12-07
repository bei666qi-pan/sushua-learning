import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {uuid,type AnnotationScope} from '../annotations/model';
import {validNotebookCards,type Notebook} from './notebook-model';
import type {CourseActor} from './store';
import {isDeepStrictEqual} from 'node:util';

export async function ownNotebookCourse(tx:TenantTransaction,actor:CourseActor) {
 const found=await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL',[actor.workspaceId,actor.learnerId]);
 if(!found.rows.length)throw Error('not_found');
}
export async function authorizeNotebookCard(runtime:PostgresRuntime,actor:CourseActor,scope:Extract<AnnotationScope,{kind:'notebook'}>) {
 const found=await runtime.withTenant(actor,tx=>tx.query(`SELECT n.id FROM course_notebooks n JOIN workspaces w ON w.id=n.workspace_id
  WHERE n.id=$1 AND n.workspace_id=$2 AND n.learner_id=$3 AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(n.cards) c WHERE c->>'id'=$4 AND c->>'kind'='ink')`,[scope.notebookId,scope.workspaceId,actor.learnerId,scope.cardId]));
 if(!found.rows.length)throw Error('annotation_not_found');
}
export function createNotebookStore(runtime:PostgresRuntime) {
 return {
  read(actor:CourseActor,id:string):Promise<Notebook>{return runtime.withTenant(actor,async tx=>{
   await ownNotebookCourse(tx,actor);
   const row=(await tx.query<Notebook>('SELECT id,version,cards,recording_id AS "recordingId" FROM course_notebooks WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[id,actor.workspaceId,actor.learnerId])).rows[0];
   if(!row)throw Error('not_found');return row;
  });},
  save(actor:CourseActor,value:Notebook):Promise<Notebook>{
   if(!uuid(value.id)||!Number.isSafeInteger(value.version)||value.version<0||!validNotebookCards(value.cards))throw Error('invalid_request');
   return runtime.withTenant(actor,async tx=>{
    await ownNotebookCourse(tx,actor);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['notebook:'+value.id]);
    const prior=(await tx.query<Notebook>('SELECT id,version,cards FROM course_notebooks WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[value.id,actor.workspaceId,actor.learnerId])).rows[0];
    if(prior&&isDeepStrictEqual(prior.cards,value.cards))return prior;
    if(prior&&prior.version!==value.version||!prior&&value.version!==0)throw Error('version_conflict');
    const saved=(await tx.query<Notebook>(`INSERT INTO course_notebooks(id,workspace_id,learner_id,cards) VALUES($1,$2,$3,$4)
     ON CONFLICT(id) DO UPDATE SET cards=excluded.cards,version=course_notebooks.version+1,updated_at=now()
     WHERE course_notebooks.workspace_id=$2 AND course_notebooks.learner_id=$3
     RETURNING id,version,cards,recording_id AS "recordingId"`,[value.id,actor.workspaceId,actor.learnerId,JSON.stringify(value.cards)])).rows[0];
    if(!saved)throw Error('not_found');return saved;
   });
  },
 };
}
