import type {DraftQuestion} from '@/lib/types';
import type {QuestionMeta,ParseStats} from '@/lib/import-types';
export type DetectedQuestions={filename?:string;questions:DraftQuestion[];questionMeta?:QuestionMeta[];stats?:ParseStats};
export type QuestionDetection = DetectedQuestions & {status:"found"|"material"|"unknown";reason?:"no_questions"|"needs_reading"|"ai_unavailable"|"partial";nextOffset?:number;materialOnly?:boolean;sourceText?:string;sourceEvidence?:Array<{stem:string;quote:string}>};

export async function detectQuestionsWithAi(source:string,fetcher:typeof fetch=fetch):Promise<QuestionDetection>{
 let offset:number|undefined;let allMaterial=true;let aggregate:QuestionDetection={status:'unknown',questions:[],questionMeta:[],sourceEvidence:[]};
 let text=source;
 for(let batch=0;batch<1;batch++){
  try{
  const response=await fetcher('/api/question-detection',{method:'POST',body:JSON.stringify({text,offset:offset??0}),headers:{'content-type':'application/json'},signal:AbortSignal.timeout(95000)});
  const data=await response.json();
  if(!response.ok)throw Error(typeof data.error==='string'?data.error:'AI 识别暂时未完成，请重试。');
  if(!['found','material','unknown'].includes(data.status)||!Array.isArray(data.questions))throw Error('识别结果不完整，请重试。');
  allMaterial&&=data.materialOnly===true||data.status==='material';
  for(const [index,question] of data.questions.entries())if(!aggregate.questions.some(q=>q.stem.replace(/\s/g,'')===question.stem.replace(/\s/g,''))){
   aggregate.questions.push(question);
   aggregate.questionMeta!.push(data.questionMeta?.[index]??{source:'ai',confidence:'low',warnings:[],rawBlockId:`detected-${batch}-${index}`,needsReview:true});
  }
  aggregate={...data,questions:aggregate.questions,questionMeta:aggregate.questionMeta,sourceEvidence:[...(aggregate.sourceEvidence??[]),...(data.sourceEvidence??[])]};
  if(data.nextOffset===undefined)return {...aggregate,status:aggregate.questions.length?'found':allMaterial?'material':'unknown'};
  if(!Number.isSafeInteger(data.nextOffset)||data.nextOffset<=(offset??0)||typeof data.sourceText!=='string')throw Error('识别进度异常，请重试。');
  offset=data.nextOffset;text=data.sourceText;
  }catch(error){if(aggregate.questions.length)return {...aggregate,status:'found',reason:'ai_unavailable'};throw error;}
 }
 return {...aggregate,status:aggregate.questions.length?'found':'unknown',reason:'partial',materialOnly:false};
}
