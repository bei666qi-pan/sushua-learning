import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultMarkItDownPython} from './markitdown/markitdown-client';
export type PdfPageAnalysis={pageNumber:number;width:number;height:number;text:string;layoutText?:string|null;lines?:Array<{text:string;bbox:number[]}>;visualRegions?:number[][];visualImages?:number[][];ambiguousMathStructure?:boolean;status:'native'|'blank'|'ocr_needed';reason:string|null;imageRegions:number[][]};
export async function analyzePdfPages(content:Uint8Array,signal:AbortSignal):Promise<PdfPageAnalysis[]>{
 const dir=await mkdtemp(path.join(tmpdir(),'sushua-page-analysis-'));
 try{
  const file=path.join(dir,'document.pdf');await writeFile(file,content);
  const script=fileURLToPath(new URL('../../../packages/markitdown-adapter/sushua_markitdown/page_analysis.py',import.meta.url));
  return await new Promise((resolve,reject)=>{
   const child=spawn(defaultMarkItDownPython(),[script,file],{stdio:['ignore','pipe','pipe']});
   const chunks:Buffer[]=[];let size=0;let ended=false;
   const fail=(error:Error)=>{if(ended)return;ended=true;child.kill('SIGTERM');reject(error);};
   const abort=()=>fail(Error('document_parse_cancelled'));signal.addEventListener('abort',abort,{once:true});
   const timeout=setTimeout(()=>fail(Error('document_page_analysis_timeout')),120000);
   child.stdout.on('data',(part:Buffer)=>{size+=part.length;if(size>64*1024*1024)fail(Error('document_content_limit'));else chunks.push(part);});
   child.stderr.resume();child.on('error',fail);
   child.on('close',code=>{clearTimeout(timeout);signal.removeEventListener('abort',abort);if(ended)return;ended=true;if(code!==0)return reject(Error('document_page_analysis_failed'));try{const pages=JSON.parse(Buffer.concat(chunks).toString());if(!Array.isArray(pages)||!pages.length)throw Error();resolve(pages);}catch{reject(Error('document_page_analysis_invalid'));}});
   if(signal.aborted)abort();
  });
 }finally{await rm(dir,{recursive:true,force:true});}
}
