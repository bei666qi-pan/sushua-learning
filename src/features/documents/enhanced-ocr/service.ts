import {readOcrObject} from './object';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import sharp from 'sharp';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {SourceObjectReader} from '@/features/security/file-scan-handler';
import {createAiControlStore} from '@/features/ai/ai-control';
import type {DocumentParseTarget,DocumentParseResult} from '../document-parse';
import {DocumentParseError,type DocumentParser} from '../document-parser';
import type {ParsePipelineWriter} from '../parse-pipeline';
import type {DocumentIrDocument} from '../document-ir';
import {mapMarkItDownToDocumentIr} from '../markitdown/markitdown-ir-mapper';
import {createPaddleOcrClient} from './paddle-client';
import type {BaiduOcrClientConfig,BaiduOcrWord} from '../baidu-ocr/baidu-client';
import {ocrPageRisk,hasDegenerateOcrOutput,type OcrQualityPolicy} from './quality';
export type OcrPolicy=OcrQualityPolicy&{enabled:boolean;autoEnabled:boolean;maxDocumentPages:number;maxDocumentCost:number;maxDailyCost:number;pricePerPage:number;version:number;priceVersion:number};
type Enhancement={canSubmit?:boolean;state:string;created_at?:string;provider_task_id?:string;result?:DocumentParseResult;error_code?:string};
export function createEnhancedOcrService(input:{database:PostgresRuntime;reader:SourceObjectReader;writer:ParsePipelineWriter;config:BaiduOcrClientConfig;client?:ReturnType<typeof createPaddleOcrClient>;now?:()=>number}){
 const client=input.client??createPaddleOcrClient(input.config);
 async function query<T>(target:DocumentParseTarget,sql:string,values:unknown[]){return input.database.withTenant({learnerId:target.jobId},async tx=>(await tx.query<{data:T}>(sql,values)).rows[0]?.data);}
 async function policy():Promise<OcrPolicy>{return input.database.withTenant({learnerId:'00000000-0000-7000-8000-000000000001'},async tx=>(await tx.query<{data:OcrPolicy}>('SELECT read_document_ocr_policy_v1() AS data')).rows[0].data);}
 async function basic(target:DocumentParseTarget,result?:DocumentParseResult,risk?:string|null,error?:string){return query<{result:DocumentParseResult;risk:string|null;enhancement_error?:string}|null>(target,'SELECT document_ocr_basic_result_v1($1,$2,$3,$4,$5::jsonb,$6,$7) AS data',[target.jobId,target.expectedAttempt,pageOf(target),target.sourceSha256,result?JSON.stringify(result):null,risk??null,error??null]);}
 async function enhance(target:DocumentParseTarget,bytes:Buffer,reason:string,signal:AbortSignal):Promise<DocumentParseResult>{
  const controls=createAiControlStore().read().config;if(!controls.enabled||controls.features['document.parse']?.enabled===false)throw new DocumentParseError('parse_disabled',false);
  const page=pageOf(target);
  const task=await query<Enhancement>(target,'SELECT claim_document_ocr_enhancement_v1($1,$2,$3,$4,$5,$6) AS data',[target.jobId,target.expectedAttempt,page,target.sourceSha256,reason,uuidv7()]);
  if(!task)throw new DocumentParseError('enhanced_ocr_ledger_unavailable',false);
  if(task.state==='settled'&&task.result){const cached=JSON.parse((await readOcrObject(input.reader,task.result.irObjectKey,signal)).toString()) as DocumentIrDocument;if(cached.document.pages.some(page=>hasDegenerateOcrOutput(page.blocks.map(block=>block.markdown??block.text??'').join('\n'))))throw new DocumentParseError('ocr_recognition_unreliable',false);return task.result;}
  if(task.state==='blocked'||task.state==='failed')throw new DocumentParseError(task.error_code??'enhanced_ocr_failed',false);
  let taskId=task.provider_task_id;
  const finish=(state:string,result?:DocumentParseResult,error?:string)=>query(target,'SELECT finish_document_ocr_enhancement_v1($1,$2,$3,$4,$5,$6::jsonb,$7) AS data',[target.jobId,target.expectedAttempt,page,state,taskId??null,result?JSON.stringify(result):null,error??null]);
  if(task.canSubmit){
   let submittedBytes:Buffer;
   try{submittedBytes=input.client?bytes:await prepareOcrImage(bytes);}catch{await finish('failed',undefined,'ocr_file_rejected');throw new DocumentParseError('ocr_file_rejected',false);}
   try{taskId=await client.submit(submittedBytes,signal);}catch{await finish('unknown',undefined,'enhanced_ocr_submission_unknown');throw new DocumentParseError('enhanced_ocr_submission_unknown',false);}
   await finish('submitted');
  }
  // A crash between sending and saving the task ID is never permission to submit again.
  if(!taskId){await finish('unknown',undefined,'enhanced_ocr_submission_unknown');throw new DocumentParseError('enhanced_ocr_submission_unknown',false);}
  {
   const started=task.created_at?Date.parse(task.created_at):(input.now??Date.now)();

   let response:Awaited<ReturnType<typeof client.query>>;
   try{response=await client.query(taskId,signal);}catch(error){if(signal.aborted)throw error;if(error instanceof DocumentParseError)throw error;throw new DocumentParseError('enhanced_ocr_query_unavailable',true);}
   if(response.state==='failed'){await finish('unknown',undefined,'enhanced_ocr_provider_failed');throw new DocumentParseError('enhanced_ocr_provider_failed',false);}
   if(response.state==='success'){
    const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
    const raw=response.raw!;const rawKey=`${prefix}baidu-ocr/${sha(raw)}.json`;
    await input.writer.writeEvidence({key:rawKey},raw,signal);
    const ir=mapMarkItDownToDocumentIr({target,parserVersion:'paddleocr-vl-v1',pages:[{pageNumber:1,markdown:response.page!.text}],rawObjectKey:rawKey,durationMs:0});
    ir.document.parser={name:'baidu-paddleocr-vl',version:'paddleocr-vl-v1'};
    ir.document.routing={...ir.document.routing,provider:'baidu-ocr',parseMode:'auto',path:'ocr_direct',requestId:taskId,billedPages:1,pageMetrics:{enhanced:true,originalPageNumber:page,reason}};
    // Provider confidence is unmeasured; keep existing IR convention without asserting verified correctness.
    const body=Buffer.from(JSON.stringify(ir)),hash=sha(body),key=`${prefix}ir/${hash}.json`;
    await input.writer.write({key},body,signal);
    const result:DocumentParseResult={irObjectKey:key,irSha256:hash,parser:'baidu-paddleocr-vl',parserVersion:'paddleocr-vl-v1',pageCount:1,irSchemaVersion:'sushua.document-ir.v1'};
    await finish('settled',result);if(hasDegenerateOcrOutput(response.page!.text))throw new DocumentParseError('ocr_recognition_unreliable',false);return result;
   }

   if((input.now??Date.now)()-started>=30*60*1000)throw new DocumentParseError('enhanced_ocr_wait_timeout',false);
  }
  throw new DocumentParseError('enhanced_ocr_pending',true);
 }
 function wrap(parser:DocumentParser):DocumentParser{return {async parse(target,signal,onProgress){
  const control=createAiControlStore().read().config;if(!control.enabled||control.features['document.parse']?.enabled===false)throw new DocumentParseError('parse_disabled',false);
  const p=await policy(),cached=await basic(target);
  let content:Buffer|undefined;
  const bytes=async()=>{if(content)return content;content=await readOcrObject(input.reader,target.sourceObjectKey,signal);if(content.length!==target.sizeBytes||sha(content)!==target.sourceSha256||!target.sourceObjectKey.startsWith(`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`))throw new DocumentParseError('invalid_document_content',false);return content;};
  const preferred=target.parseConfig.enhancedRecognition===true;
  let enhancementError:string|undefined;
  const nativeRisk=target.parseConfig.nativeTextRisk==='garbled_output'?'garbled_output':undefined;
  if(preferred||nativeRisk&&p.enabled&&p.autoEnabled){try{return await enhance(target,await bytes(),preferred?'upload_preference':nativeRisk!,signal);}catch(error){if(isEnhancementInterruption(error)||error instanceof DocumentParseError&&error.code==='ocr_recognition_unreliable')throw error;enhancementError=error instanceof DocumentParseError?error.code:'enhanced_ocr_unavailable';}}
  let result=cached?.result,risk=cached?.risk??null;
  if(!result){
   try{result=await parser.parse(target,signal,onProgress);}catch(error){
    if(p.enabled&&p.autoEnabled&&error instanceof DocumentParseError&&['ocr_output_invalid','ocr_file_rejected'].includes(error.code))return enhance(target,await bytes(),'invalid_output',signal);
    throw error;
   }
   const ir=JSON.parse((await readOcrObject(input.reader,result.irObjectKey,signal)).toString()) as DocumentIrDocument;
   const raw=JSON.parse((await readOcrObject(input.reader,ir.document.routing.rawObjectKey,signal)).toString()) as {words_result:BaiduOcrWord[]};
   risk=ocrPageRisk(raw.words_result??[],p);
   if(risk==='empty_output'||risk==='sparse_output'){
    try{const stats=await sharp(await bytes()).resize(64,64,{fit:'inside'}).flatten({background:'#fff'}).greyscale().stats();if(stats.channels[0].stdev<2)risk=null;}catch{/* Invalid image stays a risk; the provider will validate the submitted page. */}
   }
   await basic(target,result,risk,enhancementError);
  }
  if(!preferred&&risk&&(p.enabled&&p.autoEnabled||cached?.enhancement_error==='enhanced_ocr_pending')){try{return await enhance(target,await bytes(),risk,signal);}catch(error){if(isEnhancementInterruption(error)){await basic(target,result,risk,'enhanced_ocr_pending');throw error;}enhancementError=error instanceof DocumentParseError?error.code:'enhanced_ocr_unavailable';}}
  if(enhancementError)await basic(target,result,risk,enhancementError);
  if(risk)throw new DocumentParseError('ocr_recognition_unreliable',false);
  return result;
 }};}
 return {policy,basic,enhance,wrap};
}
export function pageOf(target:DocumentParseTarget){const page=target.parseConfig.ocrPageNumber??1;if(!Number.isSafeInteger(page)||Number(page)<1||Number(page)>10000)throw new DocumentParseError('invalid_ocr_page',false);return Number(page);}
export function isPending(error:unknown){return error instanceof DocumentParseError&&error.code==='enhanced_ocr_pending';}
function sha(body:Buffer){return createHash('sha256').update(body).digest('hex');}

async function prepareOcrImage(bytes:Buffer):Promise<Buffer>{
 const image=sharp(bytes,{limitInputPixels:100_000_000}),meta=await image.metadata();
 if(['png','jpeg'].includes(meta.format??'')&&bytes.length<=7*1024*1024&&(meta.width??0)<=8192&&(meta.height??0)<=8192)return bytes;
 const resized=image.rotate().resize({width:8192,height:8192,fit:'inside',withoutEnlargement:true});
 let output=await resized.clone().png().toBuffer();
 if(output.length>7*1024*1024)output=await resized.clone().flatten({background:'#fff'}).jpeg({quality:90}).toBuffer();
 if(output.length>7*1024*1024)throw new DocumentParseError('ocr_file_rejected',false);
 return output;
}

function isEnhancementInterruption(error:unknown){return error instanceof DocumentParseError&&(isPending(error)||error.retryable||['enhanced_ocr_wait_timeout','enhanced_ocr_submission_unknown','enhanced_ocr_provider_failed','enhanced_ocr_output_invalid'].includes(error.code));}
