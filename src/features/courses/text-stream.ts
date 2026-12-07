import Ajv from 'ajv';
import {JSONParser} from '@streamparser/json';
import {routedChatCompletion} from '@/features/ai/chat-transport';
import {readSse} from '@/features/tutoring/teacher-stream';
import {readAiControl,type AiFeature} from '@/features/ai/ai-control';

export type CourseTextEvent={type:'delta'|'done'|'rejected';text:string;rawText?:string;value?:Record<string,unknown>;usage?:unknown;provider?:string;model?:string;requestId?:string;finishReason?:string;providerDurationMs?:number};
export type CourseTextOptions={feature:AiFeature;maxOutputTokens:number;maxReplyChars:number;timeoutMs:number;responseSchema?:Record<string,unknown>;signal?:AbortSignal;env?:Readonly<Record<string,string|undefined>>;fetcher?:typeof fetch};

/** Cumulative prose plus the original tool response, checkpointed before interpretation. */
export async function* streamCourseAnswer(system:string,messages:Array<{role:'user'|'assistant';content:string}>,options:CourseTextOptions):AsyncGenerator<CourseTextEvent>{
 // Visible characters do not map to provider tokens (Chinese, math and tool JSON).
 // Leave bounded transport headroom; publication funds actual text.
 const tokens=options.feature==='course.notes'?Math.min(32768,Math.max(4096,options.maxOutputTokens,options.maxReplyChars*3)):options.maxOutputTokens;
 const control=readAiControl(options.feature,tokens,options.timeoutMs);
 const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(control.timeoutMs)]):AbortSignal.timeout(control.timeoutMs);
 const structured=!!options.responseSchema;
 const parser=structured?new JSONParser({paths:['$.markdown'],emitPartialTokens:true,emitPartialValues:true}):undefined;
 let text='',rawText='',usage:unknown,requestId:string|undefined,finished=false,rejectedReason:string|undefined;
 if(parser)parser.onValue=({value})=>{if(typeof value==='string')text=value;};
 const append=(chunk:string)=>{
  rawText+=chunk;
  // Character funding is an estimate, not a transport cutoff. Keep the
  // bounded response and its receipt; the caller funds actual output before publication.
  if(rawText.length>1_048_576)throw Error('teacher_provider_failed');
  if(parser)parser.write(chunk);else text=rawText;
  if(/<\/?think|\[expression:/i.test(text))throw Error('teacher_provider_failed');
 };
 const result=await routedChatCompletion({env:options.env??process.env,body:{messages:[{role:'system',content:system+(structured?' 只通过 submit_learning_result 提交结果，先写 markdown 字段。':'')},...messages],stream:true,stream_options:{include_usage:true},max_completion_tokens:control.maxOutputTokens,temperature:structured?.3:.7,...(structured?{tools:[{type:'function',function:{name:'submit_learning_result',description:'提交学习结果，不执行外部操作。',parameters:options.responseSchema}}],tool_choice:{type:'function',function:{name:'submit_learning_result'}}}:{})},timeoutMs:control.timeoutMs,signal,fetcher:options.fetcher,executionOptions:options.feature==='course.notes'?{thinking:'disabled',effort:'low'}:undefined,webSearch:false});
 if(!result.response.ok||!result.response.body)throw Error('teacher_provider_failed');
 if(result.response.headers.get('content-type')?.includes('application/json')){
  const body=await result.response.json(),choice=body.choices?.[0],message=choice?.message;
  if(message?.refusal)throw Error('teacher_provider_failed');
  const call=message?.tool_calls?.[0];
  if(structured&&(message?.tool_calls?.length!==1||call?.function?.name!=='submit_learning_result'))throw Error('teacher_provider_failed');
  const content=structured?call?.function?.arguments:message?.content;
  if(typeof content!=='string')throw Error('teacher_provider_failed');
  if(!['stop',...(structured?['tool_calls']:[])].includes(choice?.finish_reason))rejectedReason=choice?.finish_reason??'missing';
  append(content);usage=body.usage;requestId=body.id;finished=true;
  yield {type:'delta',text,rawText};
 }else{
  let functionName='';
  for await(const packet of readSse(result.response.body,signal)){
   if(packet==='[DONE]')break;
   const body=JSON.parse(packet);
   if(body.error||body.base_resp?.status_code)throw Error('teacher_provider_failed');
   if(body.usage)usage=body.usage;if(typeof body.id==='string')requestId=body.id;
   const choice=body.choices?.[0];if(!choice)continue;
   if(choice.delta?.refusal)throw Error('teacher_provider_failed');
   const calls=choice.delta?.tool_calls;
   if(calls!=null&&!Array.isArray(calls)||Array.isArray(calls)&&calls.length>0&&(!structured||calls.length!==1||(calls[0]?.index??0)!==0)){
    const indexType=(index:unknown)=>index===undefined?'missing':typeof index==='number'?(index===0?'zero':'other-number'):'invalid';
    console.warn(JSON.stringify({event:'course_stream_tool_shape_rejected',provider:result.provider,model:result.model,structured,callCount:Array.isArray(calls)?calls.length:null,indexTypes:Array.isArray(calls)?calls.slice(0,8).map(call=>indexType(call?.index)):[]}));
    throw Error('teacher_provider_failed');
   }
   if(Array.isArray(calls)&&calls.length){
    if(calls[0].function?.name){const name=String(calls[0].function.name);functionName=name.startsWith(functionName)?name:functionName+name;}
    const args=calls[0].function?.arguments;
    if(typeof args==='string'){try{append(args);}catch{throw Error('teacher_provider_failed');}yield {type:'delta',text,rawText};}
   }else if(typeof choice.delta?.content==='string'&&choice.delta.content){
    if(structured)throw Error('teacher_provider_failed');
    append(choice.delta.content);yield {type:'delta',text,rawText};
   }
   if(choice.finish_reason){
    if(!['stop',...(structured?['tool_calls']:[])].includes(choice.finish_reason)||functionName&&functionName!=='submit_learning_result')rejectedReason=choice.finish_reason;
    finished=true;
   }
  }
 }
 if(!finished||!text.trim())throw Error('teacher_provider_failed');
 const providerDurationMs=Math.round(performance.now()-result.dispatchedAt);
 if(rejectedReason){yield {type:'rejected',text,rawText,usage:usage??null,provider:result.provider,model:result.model,requestId,finishReason:rejectedReason,providerDurationMs};throw Error('teacher_provider_failed');}
 let value:Record<string,unknown>|undefined;
 if(structured){try{value=JSON.parse(rawText);}catch{throw Error('teacher_provider_failed');}}
 yield {type:'done',text,rawText,value,usage:usage??null,provider:result.provider,model:result.model,providerDurationMs,...(requestId?{requestId}:{})};
}

export function validateCourseStreamValue(value:unknown,schema:Record<string,unknown>){
 if(!new Ajv().compile(schema)(value))throw Error('teacher_provider_failed');
}
