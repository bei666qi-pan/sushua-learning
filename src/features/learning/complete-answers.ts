import {ProviderCallFailure,ProviderCallNotSent} from '../ai/model-fallback';
import type {ModelProvider} from '../ai/model-provider';
export type OriginalInput={id:string;type:string;stem:string;options:Array<{id:string;text:string}>};
type Solved={id:string;answer:string[];explanation:string;uncertain:boolean};
export function isOriginalAnswerReady(answer:{validation:'agreed'|'disagreed'|'reference';uncertain?:boolean}){
 return answer.validation!=='disagreed'&&answer.uncertain!==true;
}
export const ORIGINAL_ANSWERS_SCHEMA={type:'object',additionalProperties:false,required:['answers'],properties:{answers:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,required:['id','answer','explanation','uncertain'],properties:{id:{type:'string'},answer:{type:'array',minItems:1,maxItems:20,items:{type:'string',maxLength:10000}},explanation:{type:'string',minLength:1,maxLength:10000},uncertain:{type:'boolean'}}}}}};
export function validOriginalAnswers(value:unknown):value is {answers:Solved[]}{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;const v=value as {answers?:Solved[]};
 return Object.keys(v).length===1&&Array.isArray(v.answers)&&v.answers.length>0&&v.answers.length<=8&&v.answers.every(a=>a&&Object.keys(a).length===4&&typeof a.id==='string'&&Array.isArray(a.answer)&&a.answer.length>0&&a.answer.length<=20&&a.answer.every(x=>typeof x==='string'&&x.trim().length>0&&x.length<=10000)&&typeof a.explanation==='string'&&a.explanation.trim().length>0&&a.explanation.length<=10000&&typeof a.uncertain==='boolean');
}
export async function completeOriginalAnswers(questions:OriginalInput[],model:ModelProvider,signal?:AbortSignal){
 const compact=questions.every(q=>/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(q.id));
 const modelQuestions=questions.map((q,index)=>({...q,id:compact?`q${index+1}`:q.id}));
 const canonicalIds=new Map(modelQuestions.map((q,index)=>[q.id,questions[index].id]));
 const solve=async(batch:OriginalInput[],round:number):Promise<Solved[]>=>{
  const result=await model.generateObject({schemaVersion:1,taskType:'question.validate',responseSchema:ORIGINAL_ANSWERS_SCHEMA,input:{originalAnswers:true,round,questions:batch}},{signal});
  if(!validOriginalAnswers(result.object))throw Error('original_answers_incomplete_shape');
  if(result.object.answers.length!==batch.length)throw Error('original_answers_incomplete_count');
  const expected=new Set(batch.map(question=>question.id));
  if(new Set(result.object.answers.map(answer=>answer.id)).size!==batch.length||result.object.answers.some(answer=>!expected.has(answer.id)||!canonicalIds.has(answer.id)))throw Error('original_answers_incomplete_identity');
  const byId=new Map(result.object.answers.map(answer=>[answer.id,answer]));
  const answers=batch.map(question=>byId.get(question.id)!);
  for(const answer of answers)answer.id=canonicalIds.get(answer.id)!;
  for(const answer of answers){const q=questions.find(q=>q.id===answer.id)!;
   if(['single_choice','multiple_choice'].includes(q.type))answer.answer=answer.answer.map(a=>a.trim().toUpperCase());
   if(q.type==='true_false'){answer.answer=answer.answer.map(a=>({'正确':'对','true':'对','错误':'错','false':'错','√':'对','×':'错'}[a.trim().toLowerCase()]??a.trim()));if(answer.answer.length!==1||!['对','错'].includes(answer.answer[0]))answer.uncertain=true;}
   if(['single_choice','multiple_choice'].includes(q.type)&&(answer.answer.some(a=>!q.options.some(o=>o.id===a))||q.type==='single_choice'&&answer.answer.length!==1)){answer.uncertain=true;answer.explanation+='\n原题选项或题型与解答不一致，需要核对。';}}
  return answers;
 };
 const solveWithIsolation=async(batch:OriginalInput[],round:number):Promise<Solved[]>=>{
  try{return await solve(batch,round);}catch(error){
   const malformed=error instanceof Error&&/^original_answers_incomplete_/.test(error.message)
    ||error instanceof ProviderCallFailure&&error.code==='invalid_output'&&(!!error.receipt||error instanceof ProviderCallNotSent);
   if(batch.length===1||!malformed)throw error;
   const middle=Math.ceil(batch.length/2);
   // Keep the two independent rounds concurrent, but do not multiply their
   // in-flight reservations while isolating malformed items.
   const left=await solveWithIsolation(batch.slice(0,middle),round);
   const right=await solveWithIsolation(batch.slice(middle),round);
   return [...left,...right];
  }
 };
 const normalize=(a:string[])=>a.map(x=>({'正确':'对','true':'对','错误':'错','false':'错'}[x]??x).trim()).sort();
 const completed:Array<Solved&{validation:'agreed'|'disagreed'|'reference';gradingMode:'automatic'|'self';independentAnswer:string[]}>=[];
 signal?.throwIfAborted();
 // Both paid calls must finish their receipt handling before the job can enter
 // a terminal state, even when one independent answer fails first.
 const rounds=await Promise.allSettled([solveWithIsolation(modelQuestions,1),solveWithIsolation(modelQuestions,2)]);
 const failure=rounds.find(round=>round.status==='rejected');if(failure?.status==='rejected')throw failure.reason;
 const [first,independent]=rounds.map(round=>(round as PromiseFulfilledResult<Solved[]>).value);
 const independentById=new Map(independent.map(answer=>[answer.id,answer]));
 for(const a of first){
  const q=questions.find(item=>item.id===a.id)!;const b=independentById.get(a.id)!;
  const objective=['single_choice','multiple_choice','true_false'].includes(q.type);const agreed=!a.uncertain&&!b.uncertain&&JSON.stringify(normalize(a.answer))===JSON.stringify(normalize(b.answer));
  completed.push({...a,validation:objective?agreed?'agreed':'disagreed':a.uncertain||b.uncertain?'disagreed':'reference',gradingMode:objective&&agreed?'automatic':'self',independentAnswer:b.answer});
 }
 return completed;
}
