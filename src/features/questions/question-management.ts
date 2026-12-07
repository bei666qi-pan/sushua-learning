import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {v7 as uuidv7} from 'uuid';import {createHash} from 'node:crypto';
import {createQuestionWriteModule} from './question-write-module';
import {createQuestionReadModule} from './question-read-module';
import {createQuestionConfirmationModule} from './question-confirmation-module';
export type QuestionEdit={stem:string;options:Array<{id:string;text:string}>;answer:string[];explanation:string};
export type AnswerAccuracy='accurate'|'inaccurate';
export type ManagedQuestion=QuestionEdit&{id:string;versionId:string;type:string;excluded:boolean;checked:boolean;answerValidation:string|null;answerAccuracy:AnswerAccuracy|null};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function validateQuestionAnswer(type:string,options:Array<{id:string;text:string}>,value:unknown):string[]{
 if(!Array.isArray(value)||!value.length||!value.every(answer=>typeof answer==='string'&&answer.trim()&&answer.length<=5000))throw Error('invalid_question_answer');
 const answer=value.map(item=>item.trim());
 if(new Set(answer).size!==answer.length)throw Error('invalid_question_answer');
 if(['single_choice','multiple_choice'].includes(type)&&(options.length<2||options.length>8||answer.some(item=>!options.some(option=>option.id===item))||(type==='single_choice'&&answer.length!==1)))throw Error('invalid_question_answer');
 if(type==='true_false'&&(answer.length!==1||!['对','错','正确','错误','true','false'].includes(answer[0])))throw Error('invalid_question_answer');
 return answer;
}
export function validateQuestionEdit(type:string,value:unknown):QuestionEdit{
 if(!record(value)||typeof value.stem!=='string'||!value.stem.trim()||value.stem.length>20000||typeof value.explanation!=='string'||value.explanation.length>12000||!Array.isArray(value.options)||!Array.isArray(value.answer)||!value.answer.length||!value.answer.every(x=>typeof x==='string'&&x.trim()&&x.length<=5000))throw Error('invalid_question_edit');
 const options=value.options;if(!options.every(x=>record(x)&&typeof x.id==='string'&&typeof x.text==='string'&&x.text.trim()&&x.text.length<=2000)||new Set(options.map(x=>x.id)).size!==options.length)throw Error('invalid_question_edit');
 let answer:string[];try{answer=validateQuestionAnswer(type,options as QuestionEdit['options'],value.answer);}catch{throw Error('invalid_question_edit');}
 return {stem:value.stem.trim(),options:options as QuestionEdit['options'],answer,explanation:value.explanation.trim()};
}
export function createQuestionManagement(runtime:PostgresRuntime){
 type Actor={learnerId:string;workspaceId:string};
 async function access(tx:TenantTransaction,a:Actor,document:string){
  if(!(await tx.query(`SELECT dv.id FROM document_versions dv JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL JOIN workspaces w ON w.id=dv.workspace_id AND w.deleted_at IS NULL JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$1 AND m.role IN ('owner','editor') WHERE dv.id=$2 AND dv.workspace_id=$3`,[a.learnerId,document,a.workspaceId])).rows.length)throw Error('question_management_not_found');
 }
 async function list(a:Actor,document:string,cursor?:string,selected?:string){return runtime.withTenant(a,async tx=>{
  await access(tx,a,document);
  const rows=(await tx.query<ManagedQuestion>(`SELECT q.id,v.id AS "versionId",q.type,v.stem,v.options,v.answer,coalesce(v.explanation,'') AS explanation,q.excluded_from_practice AS excluded,EXISTS(SELECT 1 FROM question_confirmations c WHERE c.question_version_id=v.id) AS checked,v.rubric->>'answerValidation' AS "answerValidation",(SELECT rating FROM question_answer_ratings r WHERE r.workspace_id=q.workspace_id AND r.question_version_id=v.id AND r.learner_id=app_current_learner_id()) AS "answerAccuracy" FROM questions q JOIN question_versions v ON v.id=q.current_version_id WHERE q.workspace_id=$1 AND q.status<>'archived' AND EXISTS(SELECT 1 FROM question_sources s WHERE s.question_version_id=v.id AND s.document_version_id=$2) AND ($3::uuid IS NULL OR q.id>$3) AND ($4::uuid IS NULL OR q.id=$4 OR v.id=$4 OR EXISTS(SELECT 1 FROM question_versions selected_version WHERE selected_version.id=$4 AND selected_version.question_id=q.id)) ORDER BY q.id LIMIT 41`,[a.workspaceId,document,cursor??null,selected??null])).rows;
  return {items:rows.slice(0,40),nextCursor:rows.length>40?rows[39].id:null};
 });}
 async function mutate(a:Actor,document:string,input:{action:string;questionId:string;baseVersionId:string;requestKey:string;edit?:unknown;answer?:unknown;rating?:unknown;excluded?:boolean}){
  await runtime.withTenant(a,async tx=>{await access(tx,a,document);if(!(await tx.query('SELECT q.id FROM questions q JOIN question_sources s ON s.question_version_id=q.current_version_id WHERE q.id=$1 AND q.workspace_id=$2 AND s.document_version_id=$3',[input.questionId,a.workspaceId,document])).rows.length)throw Error('question_management_not_found');});
  if(input.action==='edit'){
   const reader=createQuestionReadModule(runtime),q=await reader.getQuestionVersion(a,{questionVersionId:input.baseVersionId});
   if(q.id!==input.questionId)throw Error('question_version_conflict');
   const edit=validateQuestionEdit(q.type,input.edit),sources=await reader.getQuestionSources(a,{questionVersionId:input.baseVersionId});
   const rubric={...(q.rubric as Record<string,unknown>)};delete rubric.answerValidation;
   return createQuestionWriteModule(runtime).createNextVersionIfCurrent(a,{...edit,confirmReviewed:true,versionId:uuidv7(),questionId:q.id,baseVersionId:input.baseVersionId,idempotencyKey:input.requestKey,requestHash:createHash('sha256').update(JSON.stringify([input.baseVersionId,edit])).digest('hex'),rubric,difficulty:q.difficulty,cognitiveLevel:q.cognitiveLevel,chapter:q.chapter,confidence:q.confidence,sources:sources.map(s=>({...s}))});
  }
  if(input.action==='edit_answer'){
   const reader=createQuestionReadModule(runtime),q=await reader.getQuestionVersion(a,{questionVersionId:input.baseVersionId});
   if(q.id!==input.questionId)throw Error('question_version_conflict');
   if(!Array.isArray(q.options))throw Error('invalid_question_answer');
   const options=q.options as QuestionEdit['options'],answer=validateQuestionAnswer(q.type,options,input.answer),sources=await reader.getQuestionSources(a,{questionVersionId:input.baseVersionId});
   const rubric={...(q.rubric as Record<string,unknown>)};delete rubric.answerValidation;
   return createQuestionWriteModule(runtime).createNextVersionIfCurrent(a,{stem:q.stem,options,answer,explanation:q.explanation??'',confirmReviewed:true,versionId:uuidv7(),questionId:q.id,baseVersionId:input.baseVersionId,idempotencyKey:input.requestKey,requestHash:createHash('sha256').update(JSON.stringify([input.baseVersionId,answer])).digest('hex'),rubric,difficulty:q.difficulty,cognitiveLevel:q.cognitiveLevel,chapter:q.chapter,confidence:q.confidence,sources:sources.map(s=>({...s}))});
  }
  if(input.action==='rate_answer'){
   if(!['accurate','inaccurate'].includes(String(input.rating)))throw Error('invalid_answer_rating');
   return runtime.withTenant(a,async tx=>{
    await access(tx,a,document);
    const result=await tx.query<{result:{questionVersionId:string;rating:AnswerAccuracy;status:string}}>('SELECT rate_question_answer_v1($1,$2,$3,$4) AS result',[input.questionId,input.baseVersionId,input.rating,input.requestKey]);
    return result.rows[0]?.result;
   });
  }
  if(input.action==='check')return createQuestionConfirmationModule(runtime).confirm(a,{questionId:input.questionId,questionVersionId:input.baseVersionId,idempotencyKey:input.requestKey,reviewed:true});
  if(input.action==='exclude'&&typeof input.excluded==='boolean')return runtime.withTenant(a,async tx=>{await access(tx,a,document);const result=await tx.query('UPDATE questions SET excluded_from_practice=$1 WHERE id=$2 AND workspace_id=$3 AND current_version_id=$4',[input.excluded,input.questionId,a.workspaceId,input.baseVersionId]);if(result.rowCount!==1)throw Error('question_version_conflict');return {excluded:input.excluded};});
  throw Error('invalid_question_edit');
 }
 return {list,mutate};
}
