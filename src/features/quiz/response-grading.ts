import {normalizeTrueFalse} from './true-false';
type Input = { type: "single" | "multiple" | "true_false"; answer: string[]; response: string[]; options?:unknown };
export function gradeResponse(input: Input) {
  const normalized = normalize(input.type, input.response,input.options);
  const expected = normalize(input.type, input.answer,input.options);
  const correct = normalized.length === expected.length && normalized.every((value, index) => value === expected[index]);
  return { normalized, correctness: correct ? "correct" as const : "incorrect" as const, score: correct ? 1 : 0 };
}
function normalize(type: Input["type"], values: string[],options?:unknown) { const mapped=values.map(value=>type==='true_false'?normalizeTrueFalse(value,options):value.trim().toUpperCase()).filter(Boolean);return [...new Set(mapped)].sort(); }

export function gradeMaterialResponse(input:{type:string;answer:string[];response:string[];options?:unknown;gradingMode?:string;selfEvaluation?:boolean}){
 const self=['short_answer','fill_blank'].includes(input.type)||input.gradingMode==='self';
 if(self){if(typeof input.selfEvaluation!=='boolean')throw Error('self_evaluation_required');return {normalized:input.response,correctness:input.selfEvaluation?'correct' as const:'incorrect' as const,score:input.selfEvaluation?1:0,method:'self' as const};}
 if(input.selfEvaluation!==undefined)throw Error('invalid_self_evaluation');
 const type=({single_choice:'single',multiple_choice:'multiple',true_false:'true_false'} as const)[input.type as 'single_choice'|'multiple_choice'|'true_false'];if(!type)throw Error('unsupported_response_grading');
 return {...gradeResponse({...input,type}),method:'automatic' as const};
}
