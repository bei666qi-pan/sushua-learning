import type { ModelProvider } from '../ai/model-provider';
import { solveIndependently } from './independent-question-solver';

const truth = (value:string) => ({对:'true',正确:'true',错:'false',错误:'false',true:'true',false:'false'}[value]);

/** Agreement is only one quality signal, never a grounding/publication approval. */
export async function checkIndependentAnswer(input:{model:ModelProvider;candidate:unknown;externalAiAllowed:boolean;signal?:AbortSignal}):Promise<{
  status:'agreed'|'disagreed'|'manual_review_required'; independentAnswer?:string[];
}> {
  input.signal?.throwIfAborted();
  if(input.externalAiAllowed!==true) throw new Error('external_ai_consent_required');
  if(!input.candidate || typeof input.candidate!=='object' || Array.isArray(input.candidate)) throw new Error('invalid_candidate_answer');
  const candidate=input.candidate as Record<string,unknown>;
  if(!['single_choice','multiple_choice','true_false'].includes(candidate.type as string)) return {status:'manual_review_required'};
  const answer=candidate.answer;
  if(!Array.isArray(answer) || !answer.length || !answer.every(value=>typeof value==='string') || new Set(answer).size!==answer.length) throw new Error('invalid_candidate_answer');
  if(candidate.type==='true_false') {
    if(answer.length!==1 || !truth(answer[0])) throw new Error('invalid_candidate_answer');
  } else {
    if(!Array.isArray(candidate.options)) throw new Error('invalid_candidate_answer');
    const ids=candidate.options.map(option=>option && typeof option==='object' ? option.id : undefined);
    if(answer.some(value=>!ids.includes(value)) || (candidate.type==='single_choice' ? answer.length!==1 : answer.length<2)) throw new Error('invalid_candidate_answer');
  }
  const solution=await solveIndependently(input);
  if(solution.grounded===false)return {status:'manual_review_required',independentAnswer:solution.answer};
  const normalize=(values:string[])=>values.map(value=>candidate.type==='true_false' ? truth(value) : value).sort();
  const agreed=JSON.stringify(normalize(answer))===JSON.stringify(normalize(solution.answer));
  return {status:agreed?'agreed':'disagreed',independentAnswer:solution.answer};
}
