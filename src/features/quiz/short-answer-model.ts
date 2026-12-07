export type FeedbackCriterion={id:string;text:string;sourceQuote?:string};
export type ShortAnswerFeedbackResult={summary:string;criteria:Array<{id:string;status:'covered'|'missing'|'incorrect'|'uncertain';comment:string;answerQuote:string}>;suggestion:string};
export type ShortAnswerFeedback={id:string;answer:string;state:string;result?:ShortAnswerFeedbackResult;error?:string;referenceAnswer:string[];criteria:FeedbackCriterion[]};
export function feedbackCriteria(rubric:Record<string,unknown>,answer:string[]):FeedbackCriterion[]{
 const criteria=Array.isArray(rubric.criteria)?rubric.criteria:[];
 const valid=criteria.flatMap((v:unknown)=>{if(!v||typeof v!=='object')return [];const c=v as FeedbackCriterion;return typeof c.id==='string'&&typeof c.text==='string'&&c.text.trim()?[{id:c.id,text:c.text,...(typeof c.sourceQuote==='string'?{sourceQuote:c.sourceQuote}:{})}]:[];}).slice(0,5);
 return valid.length?valid:answer.filter(Boolean).slice(0,5).map((text,i)=>({id:'c'+(i+1),text}));
}
export function parseShortAnswerFeedback(value:unknown,criteria:FeedbackCriterion[],answer:string):ShortAnswerFeedbackResult{
 const v=value as ShortAnswerFeedbackResult;
 if(!v||typeof v.summary!=='string'||!v.summary.trim()||v.summary.length>600||typeof v.suggestion!=='string'||v.suggestion.length>600||!Array.isArray(v.criteria)||v.criteria.length!==criteria.length)throw Error('teacher_provider_failed');
 const ids=new Set<string>();for(const c of v.criteria){if(!c||!criteria.some(x=>x.id===c.id)||ids.has(c.id)||!['covered','missing','incorrect','uncertain'].includes(c.status)||typeof c.comment!=='string'||!c.comment.trim()||c.comment.length>600||typeof c.answerQuote!=='string'||c.answerQuote.length>600||c.answerQuote&&!answer.includes(c.answerQuote)||['covered','incorrect'].includes(c.status)&&!c.answerQuote.trim())throw Error('teacher_provider_failed');ids.add(c.id);}
 return {summary:v.summary,criteria:v.criteria,suggestion:v.criteria.every(c=>c.status==='covered')?'得分点已覆盖，可以继续下一题。':v.suggestion};
}
export const SHORT_ANSWER_FEEDBACK_SCHEMA={type:'object',additionalProperties:false,required:['summary','criteria','suggestion'],properties:{summary:{type:'string',maxLength:600},suggestion:{type:'string',maxLength:600},criteria:{type:'array',minItems:1,maxItems:5,items:{type:'object',additionalProperties:false,required:['id','status','comment','answerQuote'],properties:{id:{type:'string'},status:{enum:['covered','missing','incorrect','uncertain']},comment:{type:'string',maxLength:600},answerQuote:{type:'string',maxLength:600}}}}}};
