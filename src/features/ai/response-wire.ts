import {privateAddress} from '@/features/courses/model';
import {readSse} from '@/features/tutoring/teacher-stream';
import type {ModelTarget} from './model-routing-config';
export type WebCitation={title:string;url:string};
export function nativeSearchWire(target:ModelTarget,body:Record<string,unknown>):{url:string;responses:boolean;body:Record<string,unknown>&{model:string;tools:Array<Record<string,unknown>&{type:string}>;tool_choice:'auto'}}{
 if(target.provider==='mimo')return {url:target.baseUrl+'/chat/completions',body:{...body,model:target.model,tools:[{type:'web_search',force_search:false,max_keyword:1,limit:3}],tool_choice:'auto'},responses:false};
 const {messages,stream,max_completion_tokens,max_tokens,temperature}=body;
 return {url:target.baseUrl+'/responses',responses:true,body:{model:target.model,input:messages,stream:stream===true,store:false,tools:[{type:'web_search',...(target.provider==='volcano'?{sources:['doubao']}:{})}],tool_choice:'auto',max_output_tokens:max_completion_tokens??max_tokens??2048,...(target.provider==='volcano'?{max_tool_calls:1,thinking:{type:'disabled'}}:/^MiniMax-M3\.1/.test(target.model)?{reasoning:{effort:'low'}}:{}),...(typeof temperature==='number'?{temperature}:{})}};
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function webCitations(value:unknown):WebCitation[]{
 const result:WebCitation[]=[],seen=new Set<string>();
 function visit(v:unknown,depth=0){if(depth>10||result.length>=16)return;if(Array.isArray(v)){for(const item of v.slice(0,100))visit(item,depth+1);return;}if(!record(v))return;
  if(typeof v.url==='string'){try{const url=new URL(v.url);if(['https:','http:'].includes(url.protocol)&&!privateAddress(url.hostname)&&!url.username&&!url.password&&!seen.has(url.href)&&url.href.length<=2000){seen.add(url.href);result.push({url:url.href,title:typeof v.title==='string'?v.title.slice(0,300):url.hostname});}}catch{}}
  for(const key of ['annotations','content','output','results','action','sources'])if(v[key])visit(v[key],depth+1);
 }visit(value);return result;
}
export function normalizeResponseBody(value:unknown){
 if(!record(value)||value.status!=='completed'||!Array.isArray(value.output))throw Error('invalid_output');
 const text=value.output.filter(record).filter(v=>v.type==='message'&&v.role==='assistant').flatMap(v=>Array.isArray(v.content)?v.content:[]).filter(record).filter(v=>v.type==='output_text'&&typeof v.text==='string').map(v=>v.text).join('\n\n');
 if(!text.trim())throw Error('invalid_output');
 return {id:value.id,model:value.model,choices:[{index:0,message:{role:'assistant',content:text,annotations:webCitations(value.output.filter(record).filter(v=>v.type==='message'))},finish_reason:'stop'}],usage:value.usage};
}
/** Normalize official Responses events at the existing chat seam, without exposing reasoning. */
export function normalizeResponseStream(response:Response,signal?:AbortSignal):Response{
 if(!response.body)throw Error('invalid_output');const body=response.body;
 const stream=new ReadableStream<Uint8Array>({async start(controller){const encoder=new TextEncoder();let complete=false,visible=false;const emit=(packet:unknown)=>controller.enqueue(encoder.encode('data: '+JSON.stringify(packet)+'\n\n'));
  try{for await(const raw of readSse(body,signal)){if(raw==='[DONE]')break;const event=JSON.parse(raw);if(event.type==='response.output_item.added'&&event.item?.type==='message'&&visible)emit({choices:[{delta:{content:'\n\n'}}]});if(event.type==='response.output_text.delta'&&typeof event.delta==='string'){visible=true;emit({choices:[{delta:{content:event.delta}}]});}
   if(['response.failed','response.incomplete','error'].includes(event.type))throw Error('invalid_output');
   if(event.type==='response.completed'){const result=normalizeResponseBody(event.response);if(!visible)emit({choices:[{delta:{content:result.choices[0].message.content}}]});emit({choices:[{delta:{annotations:result.choices[0].message.annotations},finish_reason:'stop'}],usage:result.usage,id:result.id,model:result.model});complete=true;break;}
  }if(!complete)throw Error('invalid_output');controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close();}catch(error){controller.error(error);}
 },cancel(reason){void body.cancel(reason).catch(()=>{});}});
 return new Response(stream,{headers:{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store'}});
}
