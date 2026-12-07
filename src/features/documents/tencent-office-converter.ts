import COS from 'cos-nodejs-sdk-v5';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import type {DocumentParseTarget} from './document-parse';
import {DocumentParseError} from './document-parser';
import {TENCENT_OFFICE_MAX_BYTES,TENCENT_OFFICE_MIME_TYPES} from '../uploads/file-policy';

type CosResult=Record<string,unknown>;
export type TencentCosClient={
 headObject(params:Record<string,unknown>):Promise<CosResult>;
 putObject(params:Record<string,unknown>):Promise<CosResult>;
 request(params:Record<string,unknown>):Promise<CosResult>;
 getObject(params:Record<string,unknown>):Promise<CosResult>;
 deleteObject(params:Record<string,unknown>):Promise<CosResult>;
};
export type TencentOfficeConfig={secretId:string;secretKey:string;bucket:string;region:string;timeoutMs:number};

const EXTENSION:Readonly<Record<string,string>>={
 'application/msword':'doc',
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
 'application/vnd.ms-powerpoint':'ppt',
 'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
 'application/vnd.ms-excel':'xls',
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
};
const running=new Map<string,Promise<Buffer>>();

export function isTencentOfficeDocument(mimeType:string){return TENCENT_OFFICE_MIME_TYPES.has(mimeType);}

export function createTencentOfficePdfConverter(config:TencentOfficeConfig,deps:{client?:TencentCosClient;wait?:(ms:number,signal:AbortSignal)=>Promise<void>}={}){
 validateConfig(config);
 const client=deps.client??new COS({SecretId:config.secretId,SecretKey:config.secretKey,Protocol:'https:',Timeout:Math.min(30_000,config.timeoutMs),FileParallelLimit:4}) as unknown as TencentCosClient;
 const wait=deps.wait??abortableWait;
 return async(target:DocumentParseTarget,content:Buffer,signal:AbortSignal):Promise<Buffer>=>{
  signal.throwIfAborted();
  const extension=EXTENSION[target.mimeType];
  if(!extension||!isTencentOfficeDocument(target.mimeType))throw new DocumentParseError('document_format_unsupported',false);
  if(content.length!==target.sizeBytes||content.length<1||content.length>TENCENT_OFFICE_MAX_BYTES||hash(content)!==target.sourceSha256)throw new DocumentParseError('invalid_document_content',false);
  const key=`${config.bucket}:${config.region}:${target.sourceSha256}:${extension}`;
  const active=running.get(key);if(active)return active;
  const task=convert(client,config,target,content,extension,signal,wait).finally(()=>running.delete(key));running.set(key,task);return task;
 };
}

async function convert(client:TencentCosClient,config:TencentOfficeConfig,target:DocumentParseTarget,content:Buffer,extension:string,signal:AbortSignal,wait:(ms:number,signal:AbortSignal)=>Promise<void>){
 const sourceKey=`sushua/document-preview/source/${target.sourceSha256}.${extension}`;
 const allSheets=extension==='xls'||extension==='xlsx';
 // Do not reuse an older spreadsheet PDF converted with the supplier's first-sheet default.
 const outputKey=`sushua/document-preview/output/${target.sourceSha256}${allSheets?'.all-sheets':''}.pdf`;
 const sheetPrefix=`sushua/document-preview/output/${target.sourceSha256}.sheets/`;
 const conversionOutput=allSheets?sheetPrefix+'sheet-${SheetID}-${Number}.pdf':outputKey;
 const object={Bucket:config.bucket,Region:config.region};
 try{
  try{await client.headObject({...object,Key:outputKey});return await readPdf(client,{...object,Key:outputKey},signal);}
  catch(error){if(!missing(error))throw mapped(error);}
  signal.throwIfAborted();
  await client.putObject({...object,Key:sourceKey,Body:content,ContentLength:content.length,ContentType:target.mimeType,'x-cos-meta-sha256':target.sourceSha256});
  signal.throwIfAborted();
  const host=`${config.bucket}.ci.${config.region}.myqcloud.com`;
  const created=await client.request({Method:'POST',Key:'doc_jobs',Url:`https://${host}/doc_jobs`,Body:requestXml(sourceKey,conversionOutput,config,allSheets),ContentType:'application/xml'});
  let detail=jobDetail(created);const deadline=Date.now()+config.timeoutMs;
  while(!terminal(detail.state)){
   if(Date.now()>=deadline)throw new DocumentParseError('tencent_document_conversion_timeout',true);
   await wait(750,signal);
   detail=jobDetail(await client.request({Method:'GET',Key:`doc_jobs/${detail.id}`,Url:`https://${host}/doc_jobs/${detail.id}`}));
  }
  if(detail.state!=='Success')throw new DocumentParseError('tencent_document_conversion_failed',detail.state==='Pause');
  const pdf=allSheets?await readSpreadsheetPdf(client,config,detail.result,sheetPrefix,signal):await readPdf(client,{...object,Key:outputKey},signal);
  if(allSheets)await client.putObject({...object,Key:outputKey,Body:pdf,ContentLength:pdf.length,ContentType:'application/pdf'});
  await client.deleteObject({...object,Key:sourceKey}).catch(()=>undefined);
  return pdf;
 }catch(error){if(signal.aborted)throw new DocumentParseError('document_parse_cancelled',false);if(error instanceof DocumentParseError)throw error;throw mapped(error);}
}

function requestXml(sourceKey:string,outputKey:string,config:TencentOfficeConfig,allSheets:boolean){
 return `<Request><Tag>DocProcess</Tag><Input><Object>${sourceKey}</Object></Input><Operation><DocProcess><TgtType>pdf</TgtType>${allSheets?'<SheetId>0</SheetId>':''}</DocProcess><Output><Region>${config.region}</Region><Bucket>${config.bucket}</Bucket><Object>${outputKey}</Object></Output></Operation></Request>`;
}
function jobDetail(value:CosResult){
 const response=record(value.Response)?value.Response:value;const raw=response.JobsDetail;const detail=Array.isArray(raw)?raw.length===1?raw[0]:undefined:raw;
 if(!record(detail)||typeof detail.JobId!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(detail.JobId)||typeof detail.State!=='string'||!['Submitted','Running','Success','Failed','Pause','Cancel'].includes(detail.State))throw new DocumentParseError('tencent_document_response_invalid',true);
 return{id:detail.JobId,state:detail.State,result:record(detail.Operation)?detail.Operation.DocProcessResult:undefined};
}
async function readSpreadsheetPdf(client:TencentCosClient,config:TencentOfficeConfig,value:unknown,prefix:string,signal:AbortSignal){
 if(!record(value))throw new DocumentParseError('tencent_document_response_invalid',false);
 const infos=Array.isArray(value.PageInfo)?value.PageInfo:[value.PageInfo];
 const expectedPages=Number(value.TotalPageCount),expectedSheets=Number(value.TotalSheetCount);
 if(!infos.length||!Number.isInteger(expectedPages)||expectedPages<1||expectedPages>5000||!Number.isInteger(expectedSheets)||expectedSheets<1||Number(value.FailPageCount)!==0||Number(value.SuccPageCount)!==expectedPages)throw new DocumentParseError('tencent_document_output_incomplete',false);
 const parts=infos.map(info=>{
  if(!record(info)||typeof info.TgtUri!=='string'||!Number.isInteger(Number(info.PageNo))||Number(info.PageNo)<0)throw new DocumentParseError('tencent_document_response_invalid',false);
  let key=info.TgtUri.replace(/^\//,'');
  if(/^https?:\/\//.test(key)){
   const url=new URL(key);if(url.hostname!==`${config.bucket}.cos.${config.region}.myqcloud.com`)throw new DocumentParseError('tencent_document_response_invalid',false);
   key=decodeURIComponent(url.pathname.slice(1));
  }
  if(!key.startsWith(prefix)||!/^sheet-\d+-\d+\.pdf$/.test(key.slice(prefix.length)))throw new DocumentParseError('tencent_document_response_invalid',false);
  return {key,sheet:Number(info.PageNo),part:Number(info.PicNum??1)};
 }).sort((a,b)=>a.sheet-b.sheet||a.part-b.part||a.key.localeCompare(b.key));
 // Tencent returns one PageNo=0 PDF for the whole workbook. Counts describe
 // physical PDF pages, so they must not be compared with the number of files.
 const wholeWorkbook=parts.length===1&&parts[0].sheet===0;
 if(new Set(parts.map(p=>p.key)).size!==parts.length||(!wholeWorkbook&&(parts.some(p=>p.sheet===0)||expectedSheets!==new Set(parts.map(p=>p.sheet)).size)))throw new DocumentParseError('tencent_document_output_incomplete',false);
 const merged=await PDFDocument.create();let bytes=0;
 for(const part of parts){
  const pdf=await readPdf(client,{Bucket:config.bucket,Region:config.region,Key:part.key},signal);bytes+=pdf.length;
  if(bytes>128*1024*1024)throw new DocumentParseError('tencent_document_output_invalid',false);
  let loaded:PDFDocument;try{loaded=await PDFDocument.load(pdf);}catch{throw new DocumentParseError('tencent_document_output_invalid',false);}
  if(merged.getPageCount()+loaded.getPageCount()>5000)throw new DocumentParseError('document_content_limit',false);
  signal.throwIfAborted();for(const page of await merged.copyPages(loaded,loaded.getPageIndices()))merged.addPage(page);
 }
 if(merged.getPageCount()!==expectedPages)throw new DocumentParseError('tencent_document_output_incomplete',false);
 signal.throwIfAborted();return Buffer.from(await merged.save());
}
async function readPdf(client:TencentCosClient,params:Record<string,unknown>,signal:AbortSignal){
 signal.throwIfAborted();const result=await client.getObject(params);signal.throwIfAborted();const body=result.Body;
 const pdf=Buffer.isBuffer(body)?body:body instanceof Uint8Array?Buffer.from(body):undefined;
 if(!pdf||pdf.length<8||pdf.length>128*1024*1024||pdf.subarray(0,5).toString()!=='%PDF-')throw new DocumentParseError('tencent_document_output_invalid',false);
 return pdf;
}
function terminal(state:string){return ['Success','Failed','Pause','Cancel'].includes(state);}
function missing(error:unknown){const value=record(error)?error:{};return value.statusCode===404||['NoSuchKey','NoSuchObject','NotFound'].includes(String(value.code));}
function mapped(error:unknown){const value=record(error)?error:{};const status=Number(value.statusCode);const code=String(value.code??'');
 if(status===401||status===403||/Signature|AccessDenied|InvalidAccessKey/i.test(code))return new DocumentParseError('tencent_document_auth_failed',false);
 if(status===413||/EntityTooLarge|TooLarge/i.test(code))return new DocumentParseError('document_content_limit',false);
 if(status===400&&/Unsupported|Invalid.*(?:File|Format|Type)/i.test(code))return new DocumentParseError('document_format_unsupported',false);
 return new DocumentParseError('tencent_document_preview_unavailable',status===408||status===429||status>=500||!status);
}
function validateConfig(config:TencentOfficeConfig){
 if(!/^[A-Za-z0-9_-]{8,128}$/.test(config.secretId)||!/^\S{8,256}$/.test(config.secretKey)||!/^[a-z0-9][a-z0-9-]{1,62}-[0-9]{5,20}$/.test(config.bucket)||!/^ap-[a-z]+$/.test(config.region)||!Number.isInteger(config.timeoutMs)||config.timeoutMs<10_000||config.timeoutMs>360_000)throw Error('invalid_tencent_office_config');
}
function hash(content:Buffer){return createHash('sha256').update(content).digest('hex');}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function abortableWait(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,ms);function done(){signal.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal.reason??new DOMException('Aborted','AbortError'));}signal.addEventListener('abort',abort,{once:true});});}
