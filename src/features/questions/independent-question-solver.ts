import type { ModelProvider } from '../ai/model-provider';

export const INDEPENDENT_SOLUTION_JSON_SCHEMA={type:'object',additionalProperties:false,required:['answer'],properties:{answer:{type:'array',minItems:1,maxItems:8,items:{type:'string',minLength:1,maxLength:2000}}}} as const;
export const GROUNDED_INDEPENDENT_SOLUTION_SCHEMA={...INDEPENDENT_SOLUTION_JSON_SCHEMA,required:['answer','grounded'],properties:{...INDEPENDENT_SOLUTION_JSON_SCHEMA.properties,grounded:{type:'boolean'}}} as const;
const record=(value:unknown):value is Record<string,unknown>=>value!==null && typeof value==='object' && !Array.isArray(value);

export function validateIndependentSolutionShape(value:unknown):value is {answer:string[]}{
  return record(value)&&Object.keys(value).every(key=>key==='answer')&&Array.isArray(value.answer)
    &&value.answer.length>=1&&value.answer.length<=8&&value.answer.every(answer=>typeof answer==='string'&&answer.trim().length>0&&answer.length<=2000)
    &&new Set(value.answer).size===value.answer.length;
}
export function validateGroundedIndependentSolution(value:unknown):value is {answer:string[];grounded:boolean}{
  return record(value)&&typeof value.grounded==='boolean'&&Object.keys(value).every(key=>['answer','grounded'].includes(key))&&validateIndependentSolutionShape({answer:value.answer});
}

/** Independent solution only; this is not a grounding or publication approval. */
export async function solveIndependently(input:{model:ModelProvider;candidate:unknown;externalAiAllowed:boolean;signal?:AbortSignal}):Promise<{answer:string[];grounded?:boolean}> {
  input.signal?.throwIfAborted();
  if(input.externalAiAllowed!==true) throw new Error('external_ai_consent_required');
  const question=input.candidate;
  if(!record(question) || typeof question.type!=='string' || typeof question.stem!=='string' || !question.stem.trim()
    || question.stem.length>20000 || !Array.isArray(question.options) || question.options.length>8) throw new Error('invalid_independent_question');
  const options=question.options.map(option=>{
    if(!record(option) || typeof option.id!=='string' || typeof option.text!=='string' || option.text.length>2000) throw new Error('invalid_independent_question');
    return {id:option.id,text:option.text};
  });
  const cited=question.sources;
  if(cited!==undefined&&(!Array.isArray(cited)||!cited.length||cited.length>100||cited.some(source=>!record(source)||typeof source.source_quote!=='string'||!source.source_quote.trim()||source.source_quote.length>5000||(source.context!==undefined&&(typeof source.context!=='string'||source.context.length>5000)))))throw new Error('invalid_independent_sources');
  // 引文之外附带其所在块的上下文（若有）：校验器看到的是「引文 + 引文出处段落」，
  // 碎片引文不再脱离语境判断；两者都是解析产物内的真实原文，不引入外部内容。
  const sources=Array.isArray(cited)?[...new Set(cited.flatMap(source=>{
    const quote=(source as {source_quote:string}).source_quote;
    const context=(source as {context?:unknown}).context;
    return typeof context==='string'&&context.trim()&&context!==quote?[quote,context]:[quote];
  }))]:undefined;
  const schema=sources?GROUNDED_INDEPENDENT_SOLUTION_SCHEMA:INDEPENDENT_SOLUTION_JSON_SCHEMA;
  const result=await input.model.generateObject<unknown>({schemaVersion:1,taskType:'question.validate',responseSchema:schema,
    input:{question:{type:question.type,stem:question.stem,options},...(sources?{sources,groundingReview:true}:{})}},{signal:input.signal});
  input.signal?.throwIfAborted();
  const value=result.object;
  if(sources&&(!record(value)||typeof value.grounded!=='boolean'||Object.keys(value).some(key=>!['answer','grounded'].includes(key))))throw new Error('invalid_independent_solution');
  const solution=sources&&record(value)?{answer:value.answer}:value;
  if(!validateIndependentSolutionShape(solution)) throw new Error('invalid_independent_solution');
  const answer=solution.answer;
  if(question.type==='single_choice' || question.type==='multiple_choice') {
    if((question.type==='single_choice' && answer.length!==1)
      || answer.some(id=>!options.some(option=>option.id===id))) throw new Error('invalid_independent_solution');
  }
  if(question.type==='true_false' && (answer.length!==1
    || !['对','错','正确','错误','true','false'].includes(answer[0]))) throw new Error('invalid_independent_solution');
  return {answer:[...answer],...(sources&&record(value)?{grounded:value.grounded as boolean}:{})};
}
