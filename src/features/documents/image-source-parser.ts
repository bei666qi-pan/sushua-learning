import {createHash} from 'node:crypto';
import sharp from 'sharp';
import type {SourceObjectReader} from '../security/file-scan-handler';
import {buildDocumentIr,blockSourceHash,type DocumentIrDocument} from './document-ir';
import {DocumentParseError,type DocumentParser} from './document-parser';
import type {ParsePipelineWriter} from './parse-pipeline';
import {readOcrObject} from './enhanced-ocr/object';
import {IMAGE_EVIDENCE_LABEL} from './image-evidence';

/** Freeze a private, orientation-correct image beside the OCR blocks. No model call. */
export function withImageSource(parser:DocumentParser,input:{reader:SourceObjectReader;writer:ParsePipelineWriter}):DocumentParser{
 return {async parse(target,signal,progress){
  if(!target.mimeType.startsWith('image/'))return parser.parse(target,signal,progress);
  const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
  const bytes=await readOcrObject(input.reader,target.sourceObjectKey,signal);
  if(!target.sourceObjectKey.startsWith(prefix)||bytes.length!==target.sizeBytes||hash(bytes)!==target.sourceSha256)throw new DocumentParseError('invalid_document_content',false);
  let pixels:Buffer;
  try{pixels=await sharp(bytes,{limitInputPixels:100_000_000}).rotate().resize({width:2048,height:2048,fit:'inside',withoutEnlargement:true}).png().toBuffer();}
  catch{throw new DocumentParseError('ocr_file_rejected',false);}
  if(pixels.length>7*1024*1024)pixels=await sharp(pixels).resize({width:1024,height:1024,fit:'inside'}).png().toBuffer();
  signal.throwIfAborted();
  let ir:DocumentIrDocument;
  try{
   const result=await parser.parse(target,signal,progress);
   ir=JSON.parse((await readOcrObject(input.reader,result.irObjectKey,signal)).toString()) as DocumentIrDocument;
  }catch(error){
   // Only definite recognition/content failures may use the readable pixels.
   // Pending/unknown provider outcomes, cancellation and budgets never fall through.
   if(!(error instanceof DocumentParseError)||!['ocr_recognition_unreliable','ocr_output_invalid'].includes(error.code)||error.retryable)throw error;
   const raw=Buffer.from(JSON.stringify({kind:'image-source',recognitionError:error.code,sourceSha256:target.sourceSha256}));
   const rawObjectKey=`${prefix}page-analysis/${hash(raw)}.json`;
   await input.writer.writeEvidence({key:rawObjectKey},raw,signal);
   ir=buildDocumentIr({target,parserName:'image-source',parserVersion:'image-source-v1',routing:{provider:'markitdown',path:'ocr_fallback',parseMode:'auto',requestId:target.jobId,engineVersion:'image-source-v1',durationMs:0,pageMetrics:{imageEvidence:true,recognitionError:error.code},rawObjectKey,billedPages:0},pages:[{pageNumber:1,width:1,height:1,blocks:[]}]});
  }
  const imageObjectKey=`${prefix}visual/${hash(pixels)}.png`;
  await input.writer.writeEvidence({key:imageObjectKey},pixels,signal);
  const page=ir.document.pages[0];
  if(!page||ir.document.pages.length!==1)throw new DocumentParseError('invalid_document_content',false);
  page.blocks.push({blockId:'original-image-evidence',blockType:'image',text:IMAGE_EVIDENCE_LABEL,bbox:[0,0,1,1],readingOrder:page.blocks.length,confidence:0,sourceHash:blockSourceHash(ir.document.parser.version,IMAGE_EVIDENCE_LABEL,[0,0,1,1],target.sourceSha256),imageObjectKey});
  const body=Buffer.from(JSON.stringify(ir)),irSha256=hash(body),irObjectKey=`${prefix}ir/${irSha256}.json`;
  await input.writer.write({key:irObjectKey},body,signal);
  return {irObjectKey,irSha256,parser:ir.document.parser.name,parserVersion:ir.document.parser.version,pageCount:1,irSchemaVersion:'sushua.document-ir.v1'};
 }};
}
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
