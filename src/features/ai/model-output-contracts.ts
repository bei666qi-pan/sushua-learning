import {SEMANTIC_DUPLICATE_SCHEMA,validSemanticDuplicateOutput} from '../questions/semantic-duplicates';
import {ORIGINAL_ANSWERS_SCHEMA,validOriginalAnswers} from '../learning/complete-answers';
import {TASK_QUESTION_GENERATION_SCHEMA,validTaskGeneration,REFERENCED_QUESTION_GENERATION_SCHEMA,validReferencedGeneration} from '../questions/generated-source-references';
import {unifiedTutorSchemas,validUnifiedTutorShape} from '../tutoring/generate';
import {HINT_SCHEMA,LESSON_SCHEMA,FOCUSED_SCHEMA,DRILL_SCHEMA,TUTOR_REVIEW_SCHEMA,validTutorReview,validateTutorOutput} from '../tutoring/contracts';
import {isDeepStrictEqual} from 'node:util';
import {GROUNDED_QUESTION_GENERATION_JSON_SCHEMA,GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,validateGroundedQuestionDraft} from '../questions/grounded-question-draft-validator';
import {INDEPENDENT_SOLUTION_JSON_SCHEMA,validateIndependentSolutionShape,GROUNDED_INDEPENDENT_SOLUTION_SCHEMA,validateGroundedIndependentSolution} from '../questions/independent-question-solver';
import {VARIANT_MEANING_JSON_SCHEMA,validateVariantMeaningOutput} from '../questions/variant-meaning';
import {GROUNDED_EXPLANATION_JSON_SCHEMA,validateGroundedExplanation} from '../explanations/grounded-explanation-validator';
import type {ModelGenerationRequest} from './model-provider';
import {MATERIAL_FLASHCARDS_SCHEMA,validMaterialFlashcards} from '../flashcards/material-generation';
import {singleChoiceSchema,scopedQuestionSchema,OBJECTIVE_QUESTION_TYPES,AUTO_QUESTION_TYPES} from '../questions/generation-question-types';

// Snapshot the allowed schemas once. Callers cannot weaken a contract by
// mutating an exported schema or relabeling a single draft as batch generation.
const contracts=[
  {task:'question.generate',schema:TASK_QUESTION_GENERATION_SCHEMA,validate:validTaskGeneration},
  {task:'question.validate',schema:ORIGINAL_ANSWERS_SCHEMA,validate:validOriginalAnswers},
  ...unifiedTutorSchemas.map(schema=>({task:'explanation.generate',schema,validate:(value:unknown)=>validUnifiedTutorShape(schema,value)})),
  {task:'question.validate',schema:TUTOR_REVIEW_SCHEMA,validate:validTutorReview},
  ...[[HINT_SCHEMA,'hint'],[LESSON_SCHEMA,'explain'],[FOCUSED_SCHEMA,'clarify'],[DRILL_SCHEMA,'drill']].map(([schema,mode])=>({task:'explanation.generate',schema,validate:(value:unknown)=>{try{validateTutorOutput(value,String(mode),12);return true;}catch{return false;}}})),
  {task:'flashcards.generate',schema:MATERIAL_FLASHCARDS_SCHEMA,validate:validMaterialFlashcards},
  {task:'question.generate',schema:GROUNDED_QUESTION_GENERATION_JSON_SCHEMA,validate:validBatch},
  {task:'question.generate',schema:REFERENCED_QUESTION_GENERATION_SCHEMA,validate:validReferencedGeneration},
  ...[
    {schema:TASK_QUESTION_GENERATION_SCHEMA,validate:validTaskGeneration},
    {schema:REFERENCED_QUESTION_GENERATION_SCHEMA,validate:validReferencedGeneration},
    {schema:GROUNDED_QUESTION_GENERATION_JSON_SCHEMA,validate:validBatch},
  ].map(contract=>({task:'question.generate',schema:singleChoiceSchema(contract.schema),
    validate:(value:unknown)=>validSingleChoice(contract.validate,value)})),
  ...[{schema:TASK_QUESTION_GENERATION_SCHEMA,validate:validTaskGeneration},{schema:REFERENCED_QUESTION_GENERATION_SCHEMA,validate:validReferencedGeneration},{schema:GROUNDED_QUESTION_GENERATION_JSON_SCHEMA,validate:validBatch}].map(c=>({task:'question.generate',schema:scopedQuestionSchema(c.schema,['short_answer']),validate:(value:unknown)=>c.validate(value)})),
  ...[OBJECTIVE_QUESTION_TYPES,AUTO_QUESTION_TYPES].flatMap(types=>[{schema:TASK_QUESTION_GENERATION_SCHEMA,validate:validTaskGeneration},{schema:REFERENCED_QUESTION_GENERATION_SCHEMA,validate:validReferencedGeneration},{schema:GROUNDED_QUESTION_GENERATION_JSON_SCHEMA,validate:validBatch}].map(c=>({task:'question.generate',schema:scopedQuestionSchema(c.schema,types),validate:c.validate}))),
  {task:'question.variant',schema:GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,validate:(value:unknown)=>validateGroundedQuestionDraft(value).ok},
  {task:'question.validate',schema:INDEPENDENT_SOLUTION_JSON_SCHEMA,validate:validateIndependentSolutionShape},
  {task:'question.validate',schema:GROUNDED_INDEPENDENT_SOLUTION_SCHEMA,validate:validateGroundedIndependentSolution},
  {task:'question.validate',schema:VARIANT_MEANING_JSON_SCHEMA,validate:validateVariantMeaningOutput},
  {task:'question.validate',schema:SEMANTIC_DUPLICATE_SCHEMA,validate:validSemanticDuplicateOutput},
  {task:'explanation.generate',schema:GROUNDED_EXPLANATION_JSON_SCHEMA,validate:(value:unknown)=>validateGroundedExplanation(value).ok},
].map(contract=>({...contract,schema:structuredClone(contract.schema)}));

export function isRegisteredModelRequest(request:Pick<ModelGenerationRequest,'taskType'|'responseSchema'>):boolean{
  return contracts.some(contract=>contract.task===request.taskType&&isDeepStrictEqual(contract.schema,request.responseSchema));
}

/** Shape and deterministic domain checks only. Actual source ownership,
 * source quote matching and independent answer agreement remain separate gates.
 */
export function validateRegisteredModelOutput(schema:unknown,value:unknown):boolean{
  const contract=contracts.find(contract=>isDeepStrictEqual(contract.schema,schema));
  return contract?.validate(value)??false;
}

function validBatch(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value)) return false;
  const batch=value as Record<string,unknown>;
  return Object.keys(batch).every(key=>key==='questions')&&Array.isArray(batch.questions)&&batch.questions.length<=50
    &&batch.questions.every(question=>validateGroundedQuestionDraft(question).ok);
}

function validSingleChoice(validate:(value:unknown)=>boolean,value:unknown){
  if(!validate(value))return false;
  const questions=(value as {questions:unknown[]}).questions;
  return questions.length>0&&questions.every(question=>{
    const draft=question as {type:unknown;answer:unknown};
    return draft.type==='single_choice'&&Array.isArray(draft.answer)&&draft.answer.length===1;
  });
}
