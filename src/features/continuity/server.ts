import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {learningHref,parseTarget,parseCursor,targetKey,type ContinuityEntry,type LearningTarget,type LearningAction} from './model';

const projection='key,target,cursor,status,deferred_until AS "deferredUntil",revision,updated_at AS "updatedAt",mutation_id AS "mutationId"';
export async function validateLearningTarget(tx:TenantTransaction,learnerId:string,t:LearningTarget){
 const w=(await tx.query<{title:string}>("SELECT title FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL AND course_archived_at IS NULL",[t.workspaceId,learnerId])).rows[0];if(!w)throw Error('not_found');
 let title=w.title;
 if(t.classroomId){const r=await tx.query('SELECT id FROM classroom_records WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[t.classroomId,t.workspaceId,learnerId]);if(!r.rowCount)throw Error('not_found');}
 if(t.sessionId){const r=await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[t.sessionId,t.workspaceId,learnerId]);if(!r.rowCount)throw Error('not_found');}
 if(t.rootNoteId){const r=await tx.query('SELECT chapter_id FROM course_note_chapters WHERE root_id=$1 AND chapter_id=$2 AND workspace_id=$3 AND learner_id=$4',[t.rootNoteId,t.noteId,t.workspaceId,learnerId]);if(!r.rowCount)throw Error('not_found');}
 if(t.sectionId){const r=await tx.query('SELECT id FROM course_note_sections WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND note_id=$4',[t.sectionId,t.sessionId,t.workspaceId,t.noteId]);if(!r.rowCount)throw Error('not_found');}
 if(t.kind==='plan'){const r=await tx.query("SELECT id FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='plan' AND EXISTS(SELECT 1 FROM jsonb_array_elements(body->'tasks') t WHERE t->>'id'=$4 AND t->>'completed' IS DISTINCT FROM 'true')",[t.planId,t.workspaceId,learnerId,t.taskId]);if(!r.rowCount)throw Error('not_found');}
 if(t.audioId){const r=(await tx.query<{title:string}>("SELECT title FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='audio'",[t.audioId,t.workspaceId,learnerId])).rows[0];if(!r)throw Error('not_found');title=r.title;}
 if(t.kind==='note'){const r=(await tx.query<{title:string}>('SELECT title FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind=\'note\'',[t.noteId,t.workspaceId,learnerId])).rows[0];if(!r)throw Error('not_found');title=r.title;}
 if(t.kind==='practice'&&t.attemptId){const r=await tx.query('SELECT id FROM attempts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[t.attemptId,t.workspaceId,learnerId]);if(!r.rowCount)throw Error('not_found');}
 if(t.questionVersionId){const r=await tx.query(t.attemptId?'SELECT id FROM question_versions WHERE id=$1 AND workspace_id=$2':"SELECT v.id FROM question_versions v JOIN questions q ON q.current_version_id=v.id WHERE v.id=$1 AND v.workspace_id=$2 AND q.status='ready'",[t.questionVersionId,t.workspaceId]);if(!r.rowCount)throw Error('not_found');}
 if(t.documentVersionId){const r=await tx.query('SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND d.workspace_id=$2 AND d.deleted_at IS NULL AND d.current_version_id=v.id',[t.documentVersionId,t.workspaceId]);if(!r.rowCount)throw Error('not_found');}
 if(t.deckId){const r=await tx.query('SELECT id FROM flashcard_decks WHERE id=$1 AND workspace_id=$2',[t.deckId,t.workspaceId]);if(!r.rowCount)throw Error('not_found');}
 if(t.kind==='retest'){const r=await tx.query('SELECT id FROM course_retests WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND state<>\'complete\'',[t.retestId,t.workspaceId,learnerId]);if(!r.rowCount)throw Error('not_found');}
 return title;
}
export async function readContinuity(runtime:PostgresRuntime,learnerId:string,key?:string){return runtime.withTenant({learnerId},async tx=>{
 const entries=(await tx.query<ContinuityEntry>(`SELECT ${projection} FROM learning_continuity WHERE learner_id=$1 AND ($2::text IS NULL OR key=$2) ORDER BY updated_at DESC LIMIT 100`,[learnerId,key??null])).rows;
 const preferences=(await tx.query<{value:Record<string,unknown>;revision:number}>('SELECT value,revision FROM learning_preferences WHERE learner_id=$1',[learnerId])).rows[0]??{value:{},revision:0};
 return {learnerId,entries,preferences};
});}
export async function writeContinuity(runtime:PostgresRuntime,learnerId:string,input:{target:unknown;cursor?:unknown;status?:string;defer?:boolean;revision:number;mutationId:string}){return runtime.withTenant({learnerId},async tx=>{
 const target=parseTarget(input.target),key=targetKey(target),cursor=parseCursor(input.cursor);
 // Serialize first inserts as well as later revisions. A repeated receipt is harmless.
 await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[learnerId+':continuity:'+key]);
 const prior=(await tx.query<ContinuityEntry>(`SELECT ${projection} FROM learning_continuity WHERE learner_id=$1 AND key=$2`,[learnerId,key])).rows[0];
 if(prior?.mutationId===input.mutationId)return {entry:prior};
 if((prior?.revision??0)!==input.revision)return {entry:prior,conflict:true};
 await validateLearningTarget(tx,learnerId,target);
 const entry=(await tx.query<ContinuityEntry>(`INSERT INTO learning_continuity(learner_id,workspace_id,key,target,cursor,status,deferred_until,mutation_id) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $7 THEN ((date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai')+interval '1 day') AT TIME ZONE 'Asia/Shanghai') ELSE NULL END,$8) ON CONFLICT(learner_id,key) DO UPDATE SET target=excluded.target,cursor=excluded.cursor,status=excluded.status,deferred_until=excluded.deferred_until,mutation_id=excluded.mutation_id,revision=learning_continuity.revision+1,updated_at=now() RETURNING ${projection}`,[learnerId,target.workspaceId,key,JSON.stringify(target),JSON.stringify(cursor),(input.defer?prior?.status:input.status)==='complete'?'complete':'active',input.defer===true,input.mutationId])).rows[0];return {entry};
});}
export async function continuityActions(runtime:PostgresRuntime,learnerId:string,entries:ContinuityEntry[]){return runtime.withTenant({learnerId},async tx=>{
 const actions:LearningAction[]=[];
 for(const e of entries.filter(e=>e.status==='active').slice(0,20)){
  try{if(!e.cursor.started&&Object.keys(e.cursor).length===0)continue;const t=parseTarget(e.target),title=await validateLearningTarget(tx,learnerId,t);if(t.attemptId&&!(await tx.query("SELECT id FROM attempts WHERE id=$1 AND status='active'",[t.attemptId])).rowCount)continue;if(t.kind==='review'){const eligible=await tx.query(`SELECT c.id FROM flashcards c JOIN flashcard_decks d ON d.id=c.deck_id LEFT JOIN review_states s ON s.flashcard_id=c.id AND s.learner_id=$2 WHERE c.workspace_id=$1 AND c.status='ready' AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND ($3::uuid IS NULL OR c.deck_id=$3) AND (CASE WHEN $4='new' THEN s.flashcard_id IS NULL OR s.reps=0 ELSE s.reps>0 AND s.due<=now() END) LIMIT 1`,[t.workspaceId,learnerId,t.deckId??null,t.queue??'due']);if(!eligible.rowCount)continue;}let reason='接着上次的学习';
   if(t.kind==='practice'&&e.cursor.position)reason=`上次做到第 ${e.cursor.position.index+1} 题`;
   if(t.kind==='note')reason='接着上次读到的位置';
   if(t.kind==='audio')reason=`上次听到 ${Math.floor((e.cursor.seconds??0)/60)}:${String(Math.floor((e.cursor.seconds??0)%60)).padStart(2,'0')}`;
   actions.push({id:e.key,title,reason,href:learningHref(t),cta:({note:'继续阅读',practice:'继续练习',review:'继续复习',audio:'继续回听',retest:'继续再测',plan:'继续学习'})[t.kind],type:t.kind,priority:0,updatedAt:e.updatedAt,target:t});
  }catch(error){if(!(error instanceof Error)||error.message!=='not_found')throw error;}
 }return actions;
});}
