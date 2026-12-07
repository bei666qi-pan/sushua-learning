import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import type {SourceObjectReader} from '../security/file-scan-handler';
import type {DocumentParseTarget} from './document-parse';
import {DocumentParseError,type DocumentParser} from './document-parser';
import type {DocumentIrDocument} from './document-ir';
import type {ParsePipelineWriter} from './parse-pipeline';

const OOXML_FOLDERS:Record<string,string>={
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'word/media/',
 'application/vnd.openxmlformats-officedocument.presentationml.presentation':'ppt/media/',
};
const IMAGE_MIME:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',bmp:'image/bmp',tif:'image/tiff',tiff:'image/tiff'};

export function isImageOfficeDocument(mime:string){return mime in OOXML_FOLDERS;}

export function createEmbeddedOfficeOcrParser(input:{reader:SourceObjectReader;writer:ParsePipelineWriter;ocrParser:DocumentParser;maxImages:number}):DocumentParser{
 return {async parse(target,signal,onProgress){
  const original=await readExact(input.reader,target,signal);let archive:Record<string,Uint8Array>;
  try{archive=unzipSync(original);}catch{throw new DocumentParseError('invalid_document_content',false);}
  const folder=OOXML_FOLDERS[target.mimeType];if(!folder)throw new DocumentParseError('document_format_unsupported',false);
  const images=Object.entries(archive).filter(([name,bytes])=>name.startsWith(folder)&&bytes.length>0&&IMAGE_MIME[name.split('.').pop()?.toLowerCase()??'']).sort(([a],[b])=>natural(a,b));
  if(!images.length)throw new DocumentParseError('document_format_unsupported',false);
  if(images.length>input.maxImages)throw new DocumentParseError('document_content_limit',false);
  const pages:DocumentIrDocument['document']['pages']=[];let parser='baidu-ocr',parserVersion='unknown',baseDocument:DocumentIrDocument['document']|undefined;
  const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
  for(const [index,[name,bytes]] of images.entries()){
   signal.throwIfAborted();const body=Buffer.from(bytes);const sha=hash(body);const extension=name.split('.').pop()!.toLowerCase();const key=`${prefix}embedded-office/${index+1}-${sha}.${extension}`;
   await input.writer.writeEvidence({key},body,signal);
   const result=await input.ocrParser.parse({...target,mimeType:IMAGE_MIME[extension],sourceObjectKey:key,sourceSha256:sha,sizeBytes:body.length},signal);
   const recognized=JSON.parse((await readObject(input.reader,result.irObjectKey,signal)).toString()) as DocumentIrDocument;
   baseDocument=recognized.document;
   const page=recognized.document.pages[0];if(page)pages.push({...page,pageNumber:index+1});
   parser=result.parser;parserVersion=result.parserVersion;
   await onProgress?.({phase:'window',percent:Math.round(95*(index+1)/images.length),pageCount:images.length,blockCount:pages.reduce((n,p)=>n+p.blocks.length,0)});
  }
  if(!baseDocument)throw new DocumentParseError('ocr_unavailable',true);
  const ir:DocumentIrDocument={schemaVersion:'sushua.document-ir.v1',document:{...baseDocument,source:{assetId:target.sourceAssetId,objectKey:target.sourceObjectKey,sha256:target.sourceSha256,mimeType:target.mimeType,sizeBytes:target.sizeBytes},parser:{name:parser,version:parserVersion},pages,routing:{...baseDocument.routing,path:'ocr_fallback',fallbackReason:'embedded_media_without_text',durationMs:0,billedPages:images.length,pageMetrics:{embeddedImages:images.length,complete:true}}}};
  const body=Buffer.from(JSON.stringify(ir)),sha=hash(body),key=`${prefix}ir/${sha}.json`;await input.writer.write({key},body,signal);
  return {irObjectKey:key,irSha256:sha,parser,parserVersion,pageCount:pages.length,irSchemaVersion:'sushua.document-ir.v1'};
 }};
}

async function readExact(reader:SourceObjectReader,target:DocumentParseTarget,signal:AbortSignal){const body=await readObject(reader,target.sourceObjectKey,signal);if(body.length!==target.sizeBytes||hash(body)!==target.sourceSha256)throw new DocumentParseError('invalid_document_content',false);return body;}
async function readObject(reader:SourceObjectReader,key:string,signal:AbortSignal){const parts:Buffer[]=[];for await(const part of await reader.read({key},signal)){signal.throwIfAborted();parts.push(Buffer.from(part));}return Buffer.concat(parts);}
function hash(value:Buffer){return createHash('sha256').update(value).digest('hex');}
function natural(a:string,b:string){return a.localeCompare(b,undefined,{numeric:true,sensitivity:'base'});}
