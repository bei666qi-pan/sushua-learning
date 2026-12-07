import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultMarkItDownPython} from './markitdown/markitdown-client';
import {DocumentParseError} from './document-parser';
const execute=promisify(execFile);
type RenderFailure={event:'document.page_render.failed';pageNumber:number;sourceHash:string;reason:string;durationMs:number;exitCode?:number;signal?:string};
type Execute=(binary:string,args:string[],options:{signal:AbortSignal;timeout:number;maxBuffer:number})=>Promise<unknown>;
export class PdfPageRenderError extends DocumentParseError{
 constructor(readonly diagnostic:RenderFailure){super('document_page_render_failed',false);}
}
export function createPdfPageRasterizer(options:{execute?:Execute;report?:(failure:RenderFailure)=>void}={}){return async(pdf:Buffer,signal:AbortSignal,pageNumber=1):Promise<Buffer>=>{
 if(!Number.isSafeInteger(pageNumber)||pageNumber<1||pageNumber>10000)throw new DocumentParseError('invalid_ocr_page_plan',false);
 const dir=await mkdtemp(path.join(tmpdir(),'sushua-ocr-page-')),started=Date.now();let reason='process_exit';
 try{
  const source=path.join(dir,'page.pdf'),output=path.join(dir,'page.png');await writeFile(source,pdf);
  await (options.execute??execute)(defaultMarkItDownPython(),[fileURLToPath(new URL('../../../packages/markitdown-adapter/sushua_markitdown/render_ocr_page.py',import.meta.url)),source,output,String(pageNumber)],{signal,timeout:60000,maxBuffer:1024*1024});
  reason='image_unavailable';
  const image=await readFile(output);
  if(image.length>7*1024*1024){reason='image_too_large';throw Error('invalid_render');}
  if(image.subarray(1,4).toString()!=='PNG'){reason='image_invalid';throw Error('invalid_render');}
  return image;
 }catch(error){
  if(signal.aborted)throw new DocumentParseError('document_parse_cancelled',false);
  const failure=error as {code?:unknown;killed?:boolean;signal?:unknown};
  if(reason==='process_exit'&&(failure.code==='ENOENT'||failure.code==='EACCES'))reason='process_unavailable';
  else if(failure.code==='EAGAIN'||failure.code==='ENOMEM')reason='process_resource_limit';
  else if(failure.killed)reason='process_timeout';
  const diagnostic:RenderFailure={event:'document.page_render.failed',pageNumber,sourceHash:createHash('sha256').update(pdf).digest('hex'),reason,durationMs:Date.now()-started,...(typeof failure.code==='number'?{exitCode:failure.code}:{}),...(typeof failure.signal==='string'&&/^SIG[A-Z]+$/.test(failure.signal)?{signal:failure.signal}:{})};
  (options.report??(value=>console.warn(JSON.stringify(value))))(diagnostic);
  throw new PdfPageRenderError(diagnostic);
 }
 finally{await rm(dir,{recursive:true,force:true});}
};}
export const rasterizeOcrPage=createPdfPageRasterizer();
