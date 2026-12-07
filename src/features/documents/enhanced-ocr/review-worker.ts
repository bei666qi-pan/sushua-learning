import {createHash} from 'node:crypto';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {JobHandler} from '@/features/jobs/bullmq-job-worker';
import {JobExecutionError} from '@/features/jobs/bullmq-job-worker';
import type {SourceObjectReader} from '@/features/security/file-scan-handler';
import type {ParsePipelineWriter} from '../parse-pipeline';
import {targetFromRaw} from '../document-parse';
import {DocumentParseError} from '../document-parser';
import {rasterizeOcrPage} from '../rasterize-ocr-page';
import type {createEnhancedOcrService} from './service';
import {readOcrObject} from './object';
export function withOcrReviewHandler(input:{database:PostgresRuntime;reader:SourceObjectReader;writer:ParsePipelineWriter;enhanced?:ReturnType<typeof createEnhancedOcrService>;regular:JobHandler}):JobHandler{
 return async context=>{
  const raw=await input.database.withTenant({learnerId:context.job.id},async tx=>(await tx.query<{data:Record<string,unknown>|null}>('SELECT start_document_ocr_review_v1($1,$2) AS data',[context.job.id,context.job.attempt])).rows[0].data);
  if(!raw)return input.regular(context);
  if(!input.enhanced)throw new JobExecutionError('ocr_not_configured',{retryable:false});
  const target=targetFromRaw(raw,context.job.attempt),signal=context.signal;
  try{
   let bytes:Buffer=await readOcrObject(input.reader,target.sourceObjectKey,signal);
   if(bytes.length!==target.sizeBytes||createHash('sha256').update(bytes).digest('hex')!==target.sourceSha256)throw new DocumentParseError('invalid_document_content',false);
   const page=Number(target.parseConfig.ocrPageNumber);
   if(target.mimeType==='application/pdf'){
    bytes=await rasterizeOcrPage(bytes,signal,page);
   }else if(!target.mimeType.startsWith('image/')||page!==1)throw new DocumentParseError('document_format_unsupported',false);
   const hash=createHash('sha256').update(bytes).digest('hex');const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
   const key=target.mimeType==='application/pdf'?`${prefix}ocr-input/${page}-${hash}.png`:target.sourceObjectKey;
   if(key!==target.sourceObjectKey)await input.writer.writeEvidence({key},bytes,signal);
   await context.reportProgress({phase:'document_parse',percent:20,messageCode:'enhanced_ocr_running'});
   const result=await input.enhanced.enhance({...target,mimeType:target.mimeType==='application/pdf'?'image/png':target.mimeType,sourceObjectKey:key,sourceSha256:hash,sizeBytes:bytes.length},bytes,'manual',signal);
   return {checkpoint:{enhancedOcr:true,pageNumber:page,...result}};
  }catch(error){const e=error instanceof DocumentParseError?error:new DocumentParseError('enhanced_ocr_unavailable',true);if(e.code==='enhanced_ocr_pending')return {defer:{delayMs:10000,messageCode:e.code}};throw new JobExecutionError(e.code,{retryable:e.retryable,retryAfterMs:10000});}
 };
}
