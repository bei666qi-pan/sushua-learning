export type SummarySpan={startMs:number;endMs:number;text:string};
export type LiveSummaryResult={title:string;points:Array<{text:string;sourceIndices:number[]}>};
export type LiveSummary={id:string;startMs:number;endMs:number;state:'queued'|'complete'|'failed';input?:SummarySpan[];result?:LiveSummaryResult;error?:string};
export const LIVE_SUMMARY_WINDOW=300000;
export function summaryWindows(after:number,through:number,flush=false){
 const ranges:Array<{startMs:number;endMs:number}>=[];
 while(through-after>=LIVE_SUMMARY_WINDOW||(flush&&through>after)){const endMs=Math.min(through,after+LIVE_SUMMARY_WINDOW);ranges.push({startMs:after,endMs});after=endMs;}
 return ranges;
}
export function parseLiveSummary(value:unknown,count:number):LiveSummaryResult{
 const v=value as LiveSummaryResult;
 if(!v||typeof v.title!=='string'||!v.title.trim()||v.title.length>100||!Array.isArray(v.points)||!v.points.length||v.points.length>5||v.points.some(p=>!p||typeof p.text!=='string'||!p.text.trim()||p.text.length>600||!Array.isArray(p.sourceIndices)||!p.sourceIndices.length||p.sourceIndices.some(i=>!Number.isInteger(i)||i<0||i>=count)))throw Error('source_citation_invalid');
 return {title:v.title,points:v.points};
}
const recoverableSummaryErrors=new Set(['teacher_provider_failed','teacher_timeout','teacher_rate_limited','teacher_unavailable','teacher_generation_uncertain','source_citation_invalid']);
/** A failed optional recap can still expose saved sources, without another paid call. */
export async function resolveLiveSummary<T extends {reply:string}>(spans:SummarySpan[],generate:()=>Promise<T>):Promise<{result:LiveSummaryResult;response?:T;fallback?:string}>{
 let response:T|undefined;
 try{response=await generate();return {result:parseLiveSummary(JSON.parse(response.reply),spans.length),response};}
 catch(error){
  const code=error instanceof SyntaxError?'summary_invalid_output':error instanceof Error?error.message:'';
  if(code!=='summary_invalid_output'&&!recoverableSummaryErrors.has(code))throw error;
  const indices=spans.flatMap((span,index)=>span.text.trim()?[index]:[]),count=Math.min(5,indices.length);
  if(!count)throw error;
  const points=Array.from({length:count},(_,index)=>{
   const sourceIndex=indices[count===1?0:Math.round(index*(indices.length-1)/(count-1))],text=spans[sourceIndex].text.trim();
   return {text:text.length>600?text.slice(0,599)+'…':text,sourceIndices:[sourceIndex]};
  });
  return {result:{title:'本段原话摘录',points},...(response?{response}:{}),fallback:code};
 }
}
export const LIVE_SUMMARY_SCHEMA={type:'object',additionalProperties:false,required:['title','points'],properties:{title:{type:'string',maxLength:100},points:{type:'array',minItems:1,maxItems:5,items:{type:'object',additionalProperties:false,required:['text','sourceIndices'],properties:{text:{type:'string',maxLength:600},sourceIndices:{type:'array',minItems:1,items:{type:'integer',minimum:0}}}}}}};
