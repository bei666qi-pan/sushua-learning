import {hasDuplicatedGlyphs} from './source-text-quality';
import {allowEnergyQuantity} from '@/features/energy/server';
import {measureLatency} from '../observability/latency-trace';
import {rasterizeOcrPage} from './rasterize-ocr-page';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {savePdfVisuals} from './pdf-visuals';
import type {SourceObjectReader} from '../security/file-scan-handler';
import {DocumentParseError,type DocumentParser} from './document-parser';
import type {DocumentParseTarget} from './document-parse';
import type {DocumentIrDocument} from './document-ir';
import {blockSourceHash} from './document-ir';
import {analyzePdfPages,type PdfPageAnalysis} from './pdf-page-analysis';
import {sampleOcrPages} from './baidu-ocr/ocr-page-sampler';
import {mapMarkItDownToDocumentIr} from './markitdown/markitdown-ir-mapper';
import type {MarkItDownClient} from './markitdown/markitdown-client';
import type {ParsePipelineWriter} from './parse-pipeline';
const MAX_DUPLICATE_LAYOUT_PAGES=100;
const SCRIPT_GLYPH=/[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉ᵃᵇᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ]/u;
type OcrPageState={pageNumber:number;status:string;reason:string|null};
type OcrRecovery={version:1;fullAnalysisSha256?:string;sourceSha256:string;renderKey:string;renderSha256:string;analysisSha256:string;irKey:string;irSha256:string;selected:number[];states:OcrPageState[];succeeded:number;pendingIndex:number;pageKey:string;pageSha256:string};
export function createSelectivePdfParser(input:{reader:SourceObjectReader;writer:ParsePipelineWriter;markitdown:MarkItDownClient;ocrParser:DocumentParser;maxPages:number;rasterizePage?:typeof rasterizeOcrPage;preparePdf?:(target:DocumentParseTarget,content:Buffer,signal:AbortSignal)=>Promise<Buffer>;sourceConversion?:string;analyze?:typeof analyzePdfPages;claimPages:(target:DocumentParseTarget,pages:number[])=>Promise<number[]>;saveCoverage?:(target:DocumentParseTarget,coverage:Record<string,unknown>)=>Promise<void>}):DocumentParser{
 return {async parse(target,signal,onProgress){
  const started=Date.now();const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
  const original=await measureLatency('parse.pdf.read',()=>read(target.sourceObjectKey,signal));
  if(original.length!==target.sizeBytes||hash(original)!==target.sourceSha256)throw new DocumentParseError('invalid_document_content',false);
  const recovery=await loadOcrRecovery(target,read,signal);
  if(recovery&&!input.preparePdf&&target.mimeType!=='application/pdf')throw new DocumentParseError('document_ocr_recovery_invalid',false);
  const content=recovery?(recovery.renderKey===target.sourceObjectKey?original:await read(recovery.renderKey,signal)):input.preparePdf?await input.preparePdf(target,original,signal):original;
  if(recovery&&recovery.renderKey!==target.sourceObjectKey&&hash(content)!==recovery.renderSha256)throw new DocumentParseError('document_ocr_recovery_invalid',false);
  if(content.length>128*1024*1024)throw new DocumentParseError('document_content_limit',false);
  const renderKey=recovery?.renderKey??(input.preparePdf?`${prefix}native-render/${hash(content)}.pdf`:target.sourceObjectKey);
  if(input.preparePdf&&!recovery)await input.writer.writeEvidence({key:renderKey},content,signal);
  const restoredAnalysis=recovery?await loadRecoveredAnalysis(recovery,prefix,content,read,signal):undefined;
  const fullAnalysis=restoredAnalysis??(await measureLatency('parse.pdf.analyze',()=>(input.analyze??analyzePdfPages)(content,signal))).map(page=>hasDuplicatedGlyphs(page.text)||hasDuplicatedGlyphs(page.layoutText??'')?{...page,status:'ocr_needed' as const,reason:'duplicated_glyphs'}:page);
  const allowed=await allowEnergyQuantity(fullAnalysis.length);
  const analysis=fullAnalysis.slice(0,allowed);
  const analysisSha256=hash(Buffer.from(JSON.stringify(analysis)));
  if(recovery&&analysisSha256!==recovery.analysisSha256)throw new DocumentParseError('document_ocr_recovery_invalid',false);
  let ir:DocumentIrDocument,parserVersion:string,renderFailures:Map<number,string>;
  if(recovery){
   const snapshot=await read(recovery.irKey,signal);if(hash(snapshot)!==recovery.irSha256)throw new DocumentParseError('document_ocr_recovery_invalid',false);
   try{ir=JSON.parse(snapshot.toString()) as DocumentIrDocument;}catch{throw new DocumentParseError('document_ocr_recovery_invalid',false);}
   if(ir.schemaVersion!=='sushua.document-ir.v1'||ir.document?.workspaceId!==target.workspaceId||ir.document?.id!==target.documentId||ir.document?.documentVersionId!==target.documentVersionId||ir.document?.source?.sha256!==target.sourceSha256||!Array.isArray(ir.document.pages)||ir.document.pages.length!==analysis.length||ir.document.pages.some((page,index)=>page.pageNumber!==index+1||!Array.isArray(page.blocks))||typeof ir.document.parser?.version!=='string')throw new DocumentParseError('document_ocr_recovery_invalid',false);
   parserVersion=ir.document.parser.version;
   renderFailures=new Map(recovery.states.filter(state=>state.status==='render_failed').map(state=>[state.pageNumber,state.reason??'document_page_render_failed']));
  }else{
   let converted:Awaited<ReturnType<MarkItDownClient['convert']>>;
   // Page analysis has already read every page. A second full-document layout pass scales poorly
   // for very large PDFs and can repeatedly exhaust the parse lease without adding coverage.
   // Image-only vector pages have no native reading stream for the layout
   // converter to recover; they still take the same bounded OCR path below.
   if(fullAnalysis.every(page=>page.status==='blank'||(page.status==='native'&&typeof page.layoutText==='string')||(page.status==='ocr_needed'&&page.reason==='vector_content'&&!page.text.trim())))converted={...nativeAnalysisResult(analysis,started),version:'pdfium-layout-v1',converter:'pdfium-layout',pages:analysis.map(page=>({pageNumber:page.pageNumber,markdown:page.layoutText??page.text}))};
   else if(fullAnalysis.length>MAX_DUPLICATE_LAYOUT_PAGES)converted=nativeAnalysisResult(analysis,started);
   else if(allowed<fullAnalysis.length){
    // Match a complete retry's converter/version using the funded pages only.
    const source=await PDFDocument.load(content),part=await PDFDocument.create();
    for(const page of await part.copyPages(source,analysis.map(p=>p.pageNumber-1)))part.addPage(page);
    converted=await input.markitdown.convert('application/pdf',Buffer.from(await part.save()),signal);
   }
   else try{converted=await measureLatency('parse.pdf.layout',()=>input.markitdown.convert('application/pdf',content,signal));}catch{
    if(signal.aborted)throw new DocumentParseError('document_parse_cancelled',false);
    // PDFium has independently read every page; preserve those exact texts on layout-converter failure.
    converted=nativeAnalysisResult(analysis,started);
   }
   if(converted.pages.length!==analysis.length||new Set(converted.pages.map(p=>p.pageNumber)).size!==analysis.length)throw new DocumentParseError('document_parse_incomplete',false);
   converted={...converted,pages:converted.pages.map(page=>{
    const native=analysis[page.pageNumber-1],layout=native?.layoutText;
    // A per-page table layout has independently verified character coverage.
    // Reuse it only when the fallback contains exactly the same ordered text,
    // including no image placeholders or other conversion-only material.
    if(native?.status!=='native'||typeof layout!=='string'||/!\[[^\]]*\]\([^)]+\)|<img\b/i.test(page.markdown))return page;
    if(/^[ \t]*\|[ |:-]+\|[ \t]*$/m.test(layout)&&SCRIPT_GLYPH.test(layout)&&comparableTableText(layout)===comparableTableText(page.markdown))return {...page,markdown:layout};
    const markdown=restoreInlineScripts(layout,page.markdown);
    return markdown===page.markdown?page:{...page,markdown};
   })};
   const rawKey=`${prefix}page-analysis/${analysisSha256}.json`;
   await input.writer.writeEvidence({key:rawKey},Buffer.from(JSON.stringify(analysis)),signal);
   ir=mapMarkItDownToDocumentIr({target,parserVersion:converted.version,pages:converted.pages,rawObjectKey:rawKey,durationMs:Date.now()-started});
   // The converted Office PDF has the same positioned-page contract as an
   // uploaded PDF; the crops remain bound to the original document version.
   const hasRenderedPages=target.mimeType==='application/pdf'||!!input.preparePdf;
   const visuals=hasRenderedPages?await savePdfVisuals(content,analysis,prefix,input.writer,signal,input.rasterizePage):[];
   renderFailures=new Map(visuals.filter(page=>page.renderError).map(page=>[page.pageNumber,page.renderError!]));
   for(const page of ir.document.pages){
    // A paragraph referring to an unavailable figure is incomplete evidence.
    if(renderFailures.has(page.pageNumber)){page.blocks=[];continue;}
    const native=analysis[page.pageNumber-1];
    if(native.lines?.length&&hasRenderedPages&&!/^\s*\|[ |:-]+\|\s*$/m.test(native.layoutText??'')){
     page.blocks=native.lines.map((line,index)=>({blockId:`native-${page.pageNumber}-${index}`,blockType:'text',
      text:line.text,markdown:line.text,bbox:line.bbox,readingOrder:index,confidence:1,
      sourceHash:blockSourceHash(converted.version,line.text,line.bbox,target.sourceSha256)}));
     for(const figure of visuals.find(v=>v.pageNumber===page.pageNumber)?.figures??[]){const bbox=figure.bbox;page.blocks.push({blockId:`visual-${page.pageNumber}-${page.blocks.length}`,
      blockType:'image',text:'原文图表',bbox,imageObjectKey:figure.key,readingOrder:page.blocks.length,confidence:1,
      sourceHash:blockSourceHash(converted.version,'原文图表',bbox,target.sourceSha256)});}
    }
   }
   for(const page of ir.document.pages)if(['font_unmapped','mojibake','duplicated_glyphs'].includes(analysis[page.pageNumber-1].reason??''))page.blocks=[];
   parserVersion=converted.version;
  }
  const needed=analysis.filter(p=>p.status==='ocr_needed').map(p=>p.pageNumber);
  const renderableNeeded=needed.filter(page=>!renderFailures.has(page));
  const selected=await input.claimPages(target,sampleOcrPages(renderableNeeded,input.maxPages));
  if(selected.length>80||selected.some(p=>!renderableNeeded.includes(p)))throw new DocumentParseError('invalid_ocr_page_plan',false);
  const selectedSet=new Set(selected);let succeeded=0;let halted:string|undefined,startIndex=0;
  let states:OcrPageState[]=analysis.map(p=>({pageNumber:p.pageNumber,status:renderFailures.has(p.pageNumber)?'render_failed':p.status==='ocr_needed'?'skipped_ocr_limit':p.status,reason:renderFailures.get(p.pageNumber)??p.reason}));
  if(recovery){
   if(JSON.stringify(selected)!==JSON.stringify(recovery.selected)||recovery.states.length!==analysis.length||recovery.states.some((state,index)=>state.pageNumber!==analysis[index].pageNumber))throw new DocumentParseError('document_ocr_recovery_invalid',false);
   states=recovery.states;succeeded=recovery.succeeded;startIndex=recovery.pendingIndex;
  }
  // Sparse native text on vector-handwriting pages is often just a page
  // number. It is not useful material before the handwriting is recognized.
  const nativeBlockCount=ir.document.pages.reduce((count,page)=>count+(analysis[page.pageNumber-1].reason==='vector_content'?0:page.blocks.filter(block=>(block.text??block.markdown??'').trim()).length),0);
  if(!recovery&&nativeBlockCount>0&&selected.length>0){
   const previewCoverage=coverageFor(analysis,needed,selected,states,0,input.sourceConversion);
   ir.document.routing.pageMetrics={coverage:previewCoverage};ir.document.routing.durationMs=Date.now()-started;ir.document.routing.billedPages=0;
   const preview=await persist(input.writer,target,ir,signal);
   await onProgress?.({phase:'first_useful',blockCount:nativeBlockCount,percent:Math.min(80,Math.max(25,Math.round(80*analysis.filter(page=>page.status==='native').length/Math.max(1,analysis.length)))),pageCount:analysis.length,preview});
  }
  for(const [index,number] of selected.entries()){
   if(index<startIndex)continue;
   signal.throwIfAborted();
   const page=ir.document.pages.find(p=>p.pageNumber===number)!;
   const state=states[number-1];
   if(halted){state.status='ocr_failed';state.reason=halted;continue;}
   let pageBytes:Buffer|undefined,pageKey:string|undefined;
   try{
    if(recovery&&index===startIndex){try{pageBytes=await read(recovery.pageKey,signal);}catch{throw new DocumentParseError('document_ocr_recovery_invalid',false);}}
    else pageBytes=await (input.rasterizePage??rasterizeOcrPage)(content,signal,number);
    if(recovery&&index===startIndex&&hash(pageBytes)!==recovery.pageSha256)throw new DocumentParseError('document_ocr_recovery_invalid',false);
    pageKey=`${prefix}ocr-input/${number}-${hash(pageBytes)}.png`;
    if(!recovery||index!==startIndex)await input.writer.writeEvidence({key:pageKey},pageBytes,signal);
    const pageConfig={...target.parseConfig};delete pageConfig.__ocrRecovery;
    const result=await input.ocrParser.parse({...target,parseConfig:{...pageConfig,ocrPageNumber:number,...(analysis[number-1].reason==='duplicated_glyphs'?{nativeTextRisk:'garbled_output'}:{}),...(['font_unmapped','mojibake'].includes(analysis[number-1].reason??'')?{enhancedRecognition:true}:{})},mimeType:'image/png',sourceObjectKey:pageKey,sourceSha256:hash(pageBytes),sizeBytes:pageBytes.length},signal);
    const recognized=JSON.parse((await read(result.irObjectKey,signal)).toString()) as DocumentIrDocument;
    if(['font_unmapped','mojibake','duplicated_glyphs'].includes(analysis[number-1].reason??''))page.blocks=[];
    const recognizedBlocks=recognized.document.pages.flatMap(p=>p.blocks);
    if(!recognizedBlocks.some(b=>(b.text??b.markdown??'').trim())||recognizedBlocks.some(b=>{const text=b.text??b.markdown??'';return text.includes('\ufffd')||hasDuplicatedGlyphs(text);}))throw new DocumentParseError('ocr_recognition_unreliable',false);
    const existing=page.blocks.map(b=>b.text??b.markdown??'').join('\n');
    const canonical=(text:string)=>text.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
    const native=canonical(existing);
    const additional=recognized.document.pages.flatMap(p=>p.blocks).filter(b=>{const text=b.text??b.markdown??'';return text.trim()&&!native.includes(canonical(text));});
    if(existing.trim()&&additional.length&&analysis[number-1].reason!=='vector_content'){
     // This is image evidence supplementing a complete native reading stream,
     // not a second paragraph stream. OCR remains the configured external API.
     const text=additional.map(b=>b.text??b.markdown??'').join('\n');
     page.blocks.push({blockId:`ocr-${number}-${page.blocks.length}`,blockType:'image',text,markdown:text,
      bbox:[0,0,1,1],readingOrder:page.blocks.length,confidence:Math.min(...additional.map(b=>b.confidence)),
      sourceHash:blockSourceHash(parserVersion,text,[0,0,1,1],target.sourceSha256)});
    }else for(const block of additional)page.blocks.push({...block,blockId:`ocr-${number}-${page.blocks.length}`,readingOrder:page.blocks.length,sourceHash:blockSourceHash(parserVersion,block.text??block.markdown??'',block.bbox,target.sourceSha256)});
    state.status='ocr';state.reason=analysis[number-1].reason==='font_unmapped'&&(analysis[number-1].ambiguousMathStructure||(analysis[number-1].visualRegions?.length??0)>0)?'visual_context_unverified':null;succeeded++;
   }catch(error){
    if(signal.aborted)throw new DocumentParseError('document_parse_cancelled',false);
    if(error instanceof DocumentParseError&&error.code==='document_ocr_recovery_invalid')throw error;
    if(error instanceof DocumentParseError&&error.code==='enhanced_ocr_pending'){
     if(!pageBytes||!pageKey)throw new DocumentParseError('document_ocr_recovery_invalid',false);
     const partial=await persist(input.writer,target,ir,signal);
     const pageSha256=hash(pageBytes);
     const fullBody=Buffer.from(JSON.stringify(fullAnalysis)),fullAnalysisSha256=hash(fullBody);
     if(recovery?.fullAnalysisSha256!==fullAnalysisSha256)await input.writer.writeEvidence({key:`${prefix}page-analysis/full-${fullAnalysisSha256}.json`},fullBody,signal);
     const saved:OcrRecovery={version:1,fullAnalysisSha256,sourceSha256:target.sourceSha256,renderKey,renderSha256:recovery?.renderSha256??hash(content),analysisSha256,irKey:partial.irObjectKey,irSha256:partial.irSha256,selected,states,succeeded,pendingIndex:index,pageKey,pageSha256};
     const body=Buffer.from(JSON.stringify(saved)),digest=hash(body),key=`${prefix}ocr-recovery/${digest}.json`;
     await input.writer.writeEvidence({key},body,signal);
     await onProgress?.({phase:'ocr_recovery',percent:20,pageCount:analysis.length,blockCount:0,ocrRecovery:{key,sha256:digest}});
     throw error;
    }
    state.status='ocr_failed';state.reason=error instanceof DocumentParseError?error.code:'ocr_unavailable';
    if(state.reason==='ocr_not_configured'||/budget|disabled|auth|ledger/.test(state.reason))halted=state.reason;
   }
   await onProgress?.({phase:'window',blockCount:ir.document.pages.reduce((n,p)=>n+p.blocks.length,0),percent:Math.min(95,30+65*(states.filter(p=>p.status==='ocr'||p.status==='ocr_failed').length/Math.max(1,selected.length))),pageCount:analysis.length});
  }
  const coverage=coverageFor(fullAnalysis,needed,selected,[...states,...fullAnalysis.slice(allowed).map(p=>({pageNumber:p.pageNumber,status:'skipped_energy',reason:'energy_insufficient'}))],succeeded,input.sourceConversion);
  ir.document.routing.pageMetrics={coverage};ir.document.routing.durationMs=Date.now()-started;ir.document.routing.billedPages=succeeded;
  // An empty placeholder for skipped pages keeps page provenance without claiming readable text.
  for(const p of ir.document.pages){const original=analysis[p.pageNumber-1];p.width=original.width;p.height=original.height;if(selectedSet.has(p.pageNumber))p.blocks.forEach((b,i)=>b.readingOrder=i);}
  const result=await persist(input.writer,target,ir,signal);
  await input.saveCoverage?.(target,coverage);
  const readable=ir.document.pages.some(page=>
   !(analysis[page.pageNumber-1].reason==='vector_content'&&states[page.pageNumber-1].status!=='ocr')
   &&page.blocks.some(block=>(block.text??block.markdown??'').trim()));
  if(states.some(page=>page.reason==='ocr_recognition_unreliable')&&!readable)throw new DocumentParseError('ocr_recognition_unreliable',false);
  if(states.some(page=>page.reason==='ocr_not_configured')&&!readable)throw new DocumentParseError('ocr_not_configured',false);
  if(renderFailures.size&&!readable)throw new DocumentParseError('document_page_render_failed',false);
  if(nativeBlockCount>0&&selected.length===0)await onProgress?.({phase:'first_useful',blockCount:nativeBlockCount,percent:80,pageCount:analysis.length,preview:result});
  return result;
 }};
 async function read(key:string,signal:AbortSignal){const parts:Buffer[]=[];let size=0;for await(const part of await input.reader.read({key},signal)){signal.throwIfAborted();size+=part.byteLength;if(size>128*1024*1024)throw new DocumentParseError('document_content_limit',false);parts.push(Buffer.from(part));}return Buffer.concat(parts);}
}
async function loadOcrRecovery(target:DocumentParseTarget,read:(key:string,signal:AbortSignal)=>Promise<Buffer>,signal:AbortSignal):Promise<OcrRecovery|undefined>{
 const ref=target.parseConfig.__ocrRecovery;if(ref===undefined)return;
 const invalid=()=>new DocumentParseError('document_ocr_recovery_invalid',false);
 if(!ref||typeof ref!=='object'||Array.isArray(ref))throw invalid();
 const {key,sha256}=ref as {key?:unknown;sha256?:unknown},prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
 if(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||key!==`${prefix}ocr-recovery/${sha256}.json`)throw invalid();
 const body=await read(key,signal);if(body.length>131072||hash(body)!==sha256)throw invalid();
 let saved:OcrRecovery;try{saved=JSON.parse(body.toString()) as OcrRecovery;}catch{throw invalid();}
 const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 if(saved?.version!==1||saved.fullAnalysisSha256!==undefined&&!digest(saved.fullAnalysisSha256)||saved.sourceSha256!==target.sourceSha256||!digest(saved.renderSha256)||!digest(saved.analysisSha256)||!digest(saved.irSha256)||!digest(saved.pageSha256)
  ||saved.irKey!==`${prefix}ir/${saved.irSha256}.json`||!Array.isArray(saved.selected)||saved.selected.length>80||new Set(saved.selected).size!==saved.selected.length||saved.selected.some(page=>!Number.isSafeInteger(page)||page<1)
  ||!Number.isSafeInteger(saved.pendingIndex)||saved.pendingIndex<0||saved.pendingIndex>=saved.selected.length||!Number.isSafeInteger(saved.succeeded)||saved.succeeded<0||saved.succeeded>saved.pendingIndex
  ||saved.pageKey!==`${prefix}ocr-input/${saved.selected[saved.pendingIndex]}-${saved.pageSha256}.png`||!Array.isArray(saved.states)||saved.states.length>10000||saved.states.some(state=>!state||!Number.isSafeInteger(state.pageNumber)||typeof state.status!=='string'||state.status.length>80||state.reason!==null&&typeof state.reason!=='string'))throw invalid();
 if(target.mimeType==='application/pdf'?(saved.renderKey!==target.sourceObjectKey||saved.renderSha256!==target.sourceSha256):saved.renderKey!==`${prefix}native-render/${saved.renderSha256}.pdf`)throw invalid();
 return saved;
}
/** Recover hash-bound page analysis; old checkpoints can skip a rescan when they cover the whole PDF. */
async function loadRecoveredAnalysis(recovery:OcrRecovery,prefix:string,content:Buffer,read:(key:string,signal:AbortSignal)=>Promise<Buffer>,signal:AbortSignal):Promise<PdfPageAnalysis[]|undefined>{
 const digest=recovery.fullAnalysisSha256??recovery.analysisSha256;
 const key=`${prefix}page-analysis/${recovery.fullAnalysisSha256?'full-':''}${digest}.json`;
 try{
  const body=await read(key,signal);if(hash(body)!==digest)throw Error('invalid analysis');
  const pages=JSON.parse(body.toString()) as PdfPageAnalysis[];
  if(!Array.isArray(pages)||!pages.length||pages.length>10000||pages.some((page,index)=>page?.pageNumber!==index+1||typeof page.text!=='string'||!Number.isFinite(page.width)||!Number.isFinite(page.height)||!['native','blank','ocr_needed'].includes(page.status)||!Array.isArray(page.imageRegions)))throw Error('invalid analysis');
  if(!recovery.fullAnalysisSha256&&(await PDFDocument.load(content)).getPageCount()!==pages.length)return undefined;
  return pages;
 }catch(error){
  if(signal.aborted)throw error;
  if(recovery.fullAnalysisSha256)throw new DocumentParseError('document_ocr_recovery_invalid',false);
  return undefined;
 }
}
function hash(content:Buffer){return createHash('sha256').update(content).digest('hex');}
/** Copy only positioned script glyphs when both streams match completely and in order. */
function restoreInlineScripts(layout:string,converted:string){
 if(!SCRIPT_GLYPH.test(layout))return converted;
 const normalized=(text:string)=>{const out:Array<{value:string;index:number;original:string}>=[];let index=0;
  for(const original of text){for(const value of original.normalize('NFKC'))if(!/\s/u.test(value))out.push({value,index,original});index+=original.length;}return out;};
 const source=normalized(layout),target=normalized(converted);
 if(source.length!==target.length||source.some((c,i)=>c.value!==target[i].value))return converted;
 const replacements=new Map<number,string>();
 for(let i=0;i<source.length;i++)if(SCRIPT_GLYPH.test(source[i].original)&&target[i].original===source[i].value)replacements.set(target[i].index,source[i].original);
 if(!replacements.size)return converted;
 let result='',index=0;for(const char of converted){result+=replacements.get(index)??char;index+=char.length;}return result;
}
function comparableTableText(text:string){return text.split(/\r?\n/).filter(line=>!/^\s*\|(?:[\s:-]+\|)+\s*$/.test(line)).join('').normalize('NFKC').replace(/\s/g,'');}
function nativeAnalysisResult(analysis:Awaited<ReturnType<typeof analyzePdfPages>>,started:number){return{version:'pdfium-native-v2',converter:'pdfium-native',pages:analysis.map(p=>({pageNumber:p.pageNumber,markdown:p.text})),markdown:'',durationMs:Date.now()-started};}
function coverageFor(analysis:Awaited<ReturnType<typeof analyzePdfPages>>,needed:number[],selected:number[],states:Array<{pageNumber:number;status:string;reason:string|null}>,succeeded:number,sourceConversion?:string){
 const skipped=states.filter(p=>p.status==='skipped_ocr_limit'||p.status==='ocr_failed'||p.status==='skipped_energy'||p.status==='render_failed').length;
 // OCR may recognize the text while omitting a figure on a page whose native
 // mathematical text was unreliable. Retain the original and disclose that
 // visual coverage cannot be established by the text receipt alone.
 const review=states.filter(state=>state.status==='ocr'&&state.reason==='visual_context_unverified').length;
 const failedRenders=new Set(states.filter(p=>p.status==='render_failed').map(p=>p.pageNumber));
 return{totalPages:analysis.length,nativePages:analysis.filter(p=>p.status==='native'&&!failedRenders.has(p.pageNumber)).length,blankPages:analysis.filter(p=>p.status==='blank').length,ocrNeededPages:needed.length,ocrSelectedPages:selected.length,ocrSucceededPages:succeeded,skippedPages:skipped,...(review?{visualReviewPages:review}:{}),complete:skipped===0&&review===0,...(sourceConversion?{sourceConversion}:{}),pages:states};
}
async function persist(writer:ParsePipelineWriter,target:DocumentParseTarget,ir:DocumentIrDocument,signal:AbortSignal){const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;const body=Buffer.from(JSON.stringify(ir));const sha=hash(body);const key=`${prefix}ir/${sha}.json`;await writer.write({key},body,signal);return{irObjectKey:key,irSha256:sha,parser:'markitdown',parserVersion:ir.document.parser.version,pageCount:ir.document.pages.length,irSchemaVersion:'sushua.document-ir.v1' as const};}
