import type {PostgresRuntime} from '@/db/postgres/runtime';
import {validate as isUuid} from 'uuid';
import {createQuestionReadModule} from './question-read-module';
import {validateGroundedQuestionDraft} from './grounded-question-draft-validator';
import {unresolvedOriginalVisual} from '../learning/original-structure';

/** Explicit human confirmation for sourced questions; SQL rechecks access and current version. */
export function createQuestionConfirmationModule(runtime:PostgresRuntime) {
  const reader=createQuestionReadModule(runtime);
  return {async confirm(actor:{learnerId:string},input:{questionId:string;questionVersionId:string;idempotencyKey:string;reviewed:boolean}) {
    if(input.reviewed!==true) throw new Error('explicit_review_required');
    if(![input.questionId,input.questionVersionId].every(value=>typeof value==='string'&&isUuid(value))
      ||typeof input.idempotencyKey!=='string'||!input.idempotencyKey.trim()||input.idempotencyKey.length>200) throw new Error('invalid_confirmation_request');
    const question=await reader.getQuestionVersion(actor,{questionVersionId:input.questionVersionId});
    if(question.id!==input.questionId) throw new Error('question_version_conflict');
    if(unresolvedOriginalVisual(question.rubric))throw new Error('question_source_invalid');
    const sources=await reader.getQuestionSources(actor,{questionVersionId:input.questionVersionId});
    const valid=validateGroundedQuestionDraft({type:question.type,stem:question.stem,options:question.options,answer:question.answer,
      rubric:question.rubric,difficulty:question.difficulty,cognitive_level:question.cognitiveLevel,confidence:question.confidence,
      ...(question.explanation===undefined?{}:{explanation:question.explanation}),...(question.chapter===undefined?{}:{chapter:question.chapter}),
      sources:sources.map(s=>({document_version_id:s.documentVersionId,page_id:s.pageId,block_id:s.blockId,bbox:s.bbox,
        ...(s.sourceRepresentation ? {source_representation:s.sourceRepresentation} : {}),source_quote:s.sourceQuote,source_hash:s.sourceHash,relation:s.relation}))});
    if(!valid.ok) throw new Error(`invalid_confirmation_question:${valid.issues[0].code}`);
    return runtime.withTenant({...actor,workspaceId:question.workspaceId},async({query})=>{
      const result=await query<{result:unknown}>('SELECT confirm_question_v1($1,$2,$3) AS result',[input.questionId,input.questionVersionId,input.idempotencyKey]);
      const row=result.rows[0]?.result;
      if(!row||typeof row!=='object'||!('questionId' in row)||row.questionId!==input.questionId
        ||!('questionVersionId' in row)||row.questionVersionId!==input.questionVersionId||!('status' in row)||row.status!=='ready') throw new Error('invalid_confirmation_result');
      return {questionId:input.questionId,questionVersionId:input.questionVersionId,status:'ready' as const};
    });
  }};
}
