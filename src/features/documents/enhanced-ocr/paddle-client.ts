import {DocumentParseError} from '../document-parser';
import {createBaiduOcrClient,type BaiduOcrClientConfig} from '../baidu-ocr/baidu-client';
const TASK='/rest/2.0/brain/online/v2/paddle-vl-parser/task';
export type PaddlePage={text:string;layouts?:unknown[];meta?:{page_width?:number;page_height?:number}};
export function createPaddleOcrClient(config:BaiduOcrClientConfig){
 const transport=createBaiduOcrClient(config);
 return {
  async submit(bytes:Buffer,signal:AbortSignal){
   const response=await transport.request(TASK,new URLSearchParams({file_data:bytes.toString('base64'),file_name:bytes[0]===0xff&&bytes[1]===0xd8?'page.jpg':'page.png'}),signal);
   const id=record(response.result).task_id;
   if(typeof id!=='string'||!id||id.length>240)throw new DocumentParseError('enhanced_ocr_submission_unknown',false);
   return id;
  },
  async query(taskId:string,signal:AbortSignal):Promise<{state:'pending'|'failed'|'success';page?:PaddlePage;raw?:Buffer}>{
   const response=record((await transport.request(TASK+'/query',new URLSearchParams({task_id:taskId}),signal)).result);
   if(response.status==='failed')return {state:'failed'};
   if(response.status==='pending'||response.status==='running')return {state:'pending'};
   if(response.status!=='success'||typeof response.parse_result_url!=='string')throw new DocumentParseError('enhanced_ocr_output_invalid',true);
   const url=new URL(response.parse_result_url);
   if(url.protocol!=='https:'||!url.hostname.endsWith('.bcebos.com')||url.username||url.password||url.port)throw new DocumentParseError('enhanced_ocr_output_invalid',false);
   const res=await (config.fetch??fetch)(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(config.timeoutMs)]),redirect:'error'});
   if(!res.ok)throw new DocumentParseError('enhanced_ocr_result_unavailable',true);
   const chunks:Uint8Array[]=[];let size=0;
   if(!res.body)throw new DocumentParseError('enhanced_ocr_output_invalid',true);
   const reader=res.body.getReader();
   try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>16*1024*1024)throw new DocumentParseError('enhanced_ocr_output_invalid',false);chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   const raw=Buffer.concat(chunks);let body:unknown;try{body=JSON.parse(raw.toString());}catch{throw new DocumentParseError('enhanced_ocr_output_invalid',true);}
   const pages=record(body).pages;
   if(!Array.isArray(pages)||pages.length!==1||typeof record(pages[0]).text!=='string')throw new DocumentParseError('enhanced_ocr_output_invalid',false);
   return {state:'success',page:{...pages[0] as PaddlePage,text:withoutProviderLinks((pages[0] as PaddlePage).text)},raw};
  },
 };
}
function record(v:unknown):Record<string,unknown>{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};}

function withoutProviderLinks(text:string){
 return text.replace(/https?:\/\/[^\s<>"')]+/g,value=>{try{return new URL(value).hostname.endsWith('.bcebos.com')?'':value;}catch{return value;}});
}
