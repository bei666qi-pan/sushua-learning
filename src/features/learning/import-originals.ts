import {createHash} from 'node:crypto';
import {parseText,type ParseOutput} from '@/lib/parser';
import type {LearningSource} from './material-batches';
import {validateGroundedQuestionDraft} from '../questions/grounded-question-draft-validator';
import {originalStructureIssue} from './original-structure';
import {originalDisplayText} from './original-display';
import {recognitionOf,frozenQuote} from './original-recognition';
import {originalReadingSources} from './original-reading-sources';
import {floatingOriginalMaterials} from './original-floating-materials';
import {originalTranscripts} from './original-transcript';
import {originalAnswerKey} from './original-answer-key';
import {originalFigures,originalVisualPages} from './original-visuals';
import type {PdfVisualPage} from '../documents/pdf-visuals';
function sourceReadingView(source:LearningSource){
 const canonical=(value:string)=>value.normalize('NFKC').replace(/\s/g,'');
 const starts:number[]=[],ends:number[]=[];let position=0,text='';
 // Repeated LaTeX spacing commands carry no mathematical content. Keep the
 // external OCR receipt untouched and map the reading projection to raw offsets.
 const spacers=[...source.sourceQuote.matchAll(/(?:\\(?:qquad|quad)\s*){4,}/g)].map(m=>({start:m.index??0,end:(m.index??0)+m[0].length}));
 let readingText='';
 for(const char of source.sourceQuote){
  if(!spacers.some(range=>position>=range.start&&position<range.end)){
   readingText+=char;const value=canonical(char);text+=value;
   for(let i=0;i<value.length;i++){starts.push(position);ends.push(position+char.length);}
  }
  position+=char.length;
 }
 const raw=text,fallback={readingText,text:raw,starts,ends};
 if(source.blockType!=='table'||!source.markdown?.trim())return fallback;
 const lines=source.markdown.trim().split('\n');
 if(lines.some(line=>!/^\s*\|.*\|\s*$/.test(line)||line.includes('\\|')))return fallback;
 const cells=lines.map(line=>line.trim().slice(1,-1).split('|').map(cell=>cell.trim()));
 if(cells.length<3||cells.some(row=>row.length!==2)||!/^(?:编号|序号|行号|No\.?|Index)$/i.test(cells[0][0])||!cells[1].every(cell=>/^:?-+:?$/.test(cell)))return fallback;
 const rows=cells.slice(2);
 if(rows.some((row,i)=>row[0]!==String(i+1)))return fallback;
 if(!rows.some(row=>/^A[.)、:]\s*\S/.test(row[1]))||!rows.some(row=>/^B[.)、:]\s*\S/.test(row[1])))return fallback;
 // Markdown may restore row boundaries only when every cell matches the exact
 // frozen text in order. The row labels are layout, not printed question IDs.
 const all=[cells[0],...rows];if(canonical(all.flat().join(' '))!==raw)return fallback;
 const projectedStarts:number[]=[],projectedEnds:number[]=[];let offset=canonical(cells[0].join(' ')).length;
 for(const row of rows){offset+=canonical(row[0]).length;const content=canonical(row[1]);for(let i=0;i<content.length;i++){projectedStarts.push(starts[offset+i]);projectedEnds.push(ends[offset+i]);}offset+=content.length;}
 return {readingText:rows.map(row=>row[1]).join('\n'),text:rows.map(row=>canonical(row[1])).join(''),starts:projectedStarts,ends:projectedEnds};
}
/** Long project exercises can use document headings as their only boundaries.
 * Require an exercise-list preamble and repeated explicit tasks so ordinary
 * chapters and their numbered assumptions are never promoted into questions. */
function headingOriginals(sources:readonly LearningSource[],allSources:readonly LearningSource[]):ParseOutput|null{
 const headings=sources.flatMap((source,index)=>source.blockType==='heading'&&Number.isInteger(source.headingLevel)?[{index,level:source.headingLevel!}]:[]);
 if(headings.length<2)return null;
 for(const level of [...new Set(headings.map(h=>h.level))].sort((a,b)=>a-b)){
  const starts=headings.filter(h=>h.level===level).map(h=>h.index);if(starts.length<2)continue;
  const preamble=sources.slice(0,starts[0]);
  const listTitle=preamble.some(s=>s.blockType==='heading'&&/(?:试题|习题|练习题|exercises?|problem\s+set)/i.test(s.sourceQuote));
  const listLabel=preamble.some(s=>/^\s*(?:\*\*)?(?:题目|试题|习题|练习题|exercises?|problem\s+set)(?:\*\*)?\s*[:：]/im.test(s.sourceQuote));
  if(!listTitle&&!listLabel)continue;
  // A single explicit requirement that applies to every exercise is part of
  // each problem, rather than an instruction to the parser or a new answer.
  // Preserve its exact source span; avoid copying administrative preambles.
  const commonRequirement=preamble.flatMap(s=>s.sourceQuote.split('\n')).map(line=>line.trim()).find(line=>
   line.length<=240&&/(?:所有|全部|每道|各题|每题|均|统一)/.test(line)&&/(?:要求|必须|须|应|使用|采用|完成)/.test(line)&&!/@|联系|提交|截止|成绩/.test(line));
  const sections=starts.map(start=>{
   const end=headings.find(h=>h.index>start&&h.level<=level)?.index??sources.length;
   const first=allSources.findIndex(s=>s.blockId===sources[start].blockId),next=end<sources.length?allSources.findIndex(s=>s.blockId===sources[end].blockId):allSources.length;
   const missingVisual=first>=0&&allSources.slice(first,next<0?allSources.length:next).some(s=>s.blockType==='image');
   return {text:sources.slice(start,end).map(s=>s.sourceQuote).join('\n\n').trim(),missingVisual};
  });
  const hasTask=(text:string)=>/(?:仿真|建模|研究|实验|设计|计算|答题|作业|编程|分析)要求|(?:请|试)(?:设计|计算|分析|证明|建立|编写|求解|模拟|完成)|(?:任务是|任务要求|请完成)/.test(text)||/(?:模型|系统)输入/.test(text)&&/(?:模型|系统)输出/.test(text)&&/要求/.test(text);
  if(sections.filter(s=>hasTask(s.text)).length<2||sections.filter(s=>hasTask(s.text)).length/sections.length<.65)continue;
  const blocks=sections.filter(s=>s.text.length>=20).map(({text,missingVisual},index)=>({id:`heading-exercise-${index+1}`,rawText:text,sourceStem:text,...(commonRequirement?{contextText:commonRequirement}:{}),question:{type:'short' as const,stem:text,options:[],answer:''},confidence:'high' as const,warnings:missingVisual?['embedded_visual_unavailable']:[]}));
  return {blocks,questions:blocks.map(b=>b.question),leftovers:[]};
 }
 return null;
}
export function extractOriginals(sources:readonly LearningSource[],visualPages:PdfVisualPage[]=originalVisualPages(sources)){
 const unique=originalReadingSources(sources);
 const fullPage=(bbox:readonly number[])=>bbox.every((value,index)=>value===[0,0,1,1][index]);
 const unlocatedImages=new Set(sources.filter(source=>source.blockType==='image'&&source.imageObjectKey&&fullPage(source.bbox)).map(source=>source.pageId));
 const canonical=(value:string)=>value.normalize('NFKC').replace(/\s/g,'');
 let offset=0;const ranges=unique.map(source=>{const view=sourceReadingView(source),start=offset;offset+=view.text.length;return {source,start,end:offset,...view};});
 const joined=ranges.map(r=>r.text).join('');
 const text=ranges.map(r=>r.readingText).join('\n\n'),key=originalAnswerKey(text);const parsed=headingOriginals(unique,sources)??parseText(key.body),transcripts=originalTranscripts(text),floating=floatingOriginalMaterials(sources,parsed.blocks,visualPages);let cursor=0;
 return parsed.blocks.flatMap((block,ordinal)=>{
  const q=block.question;if(!q)return [];
  // A whole lecture can be misread as one numbered question when a slide deck
  // starts with "1.". It cannot fit the persisted question contract and is
  // material, so reject it before choosing the original-question path.
  if(q.stem.length>20_000)return [];
  // Numbered technical procedures often use an imperative-looking section
  // title followed by a formula definition, for example "5）计算签名" and
  // "signature = ...".  That is an explanation step, not an exercise asking
  // the learner to calculate an unknown value.
  const stemLines=q.stem.split('\n').map(line=>line.trim()).filter(Boolean);
  const formulaStep=q.type==='short'&&!q.answer&&!q.options.length&&stemLines.length>=2&&
   /^(?:计算|构造|生成|创建|添加|规范化|设置|配置|校验|验证)[\p{Script=Han}A-Za-z /_-]{0,16}$/u.test(stemLines[0])&&
   !/(?:下列|给定|根据|请|如何|什么|为什么|为何|哪|求|证明)/.test(stemLines[0])&&stemLines.slice(1).some(line=>/[=＝]/.test(line));
  if(formulaStep)return [];
  const raw=canonical(block.rawText),stem=canonical(block.sourceStem??q.stem);
  const placeholder=block.number!==undefined&&q.stem===`第${block.number}题`;
  const poolStart=placeholder&&block.contextText?joined.indexOf(canonical(block.contextText),cursor):-1;
  const searchFrom=poolStart>=0?poolStart+canonical(block.contextText!).length:cursor;
  const printed=placeholder?`${block.number}.`:raw;let start=joined.indexOf(printed,searchFrom);let end=start+printed.length;
  if(start<0){
   start=joined.indexOf(stem,cursor);end=start+stem.length;
   if(start<0){
    const lines=(block.sourceStem??q.stem).split('\n').map(canonical).filter(Boolean);
    start=joined.indexOf(lines[0],cursor);end=start;
    for(const line of lines){const at=joined.indexOf(line,end);if(at<0){start=-1;break;}end=at+line.length;}
   }
   for(const option of q.options){const at=joined.indexOf(canonical(option),end);if(at>=0)end=at+canonical(option).length;}
   const answerLine=block.rawText.split('\n').find(line=>/^\s*(?:【\s*(?:参考|正确|标准)?答案\s*】|(?:参考|正确|标准)?答案)\s*[:：]/.test(line));
   if(answerLine){const at=joined.indexOf(canonical(answerLine),end);if(at>=end&&at-end<200)end=at+canonical(answerLine).length;}
  }
  if(start<0)return [];cursor=end;
  const context=block.contextText?canonical(block.contextText):'';
  const contextStart=context?joined.lastIndexOf(context,start):-1;
  const transcript=block.listening?transcripts.find(t=>t.number===block.number):undefined;
  const transcriptStart=transcript?joined.indexOf(canonical(transcript.rawText),end):-1;
  const spans=[...(transcriptStart>=0&&transcript?[{start:transcriptStart,end:transcriptStart+canonical(transcript.rawText).length}]:[]),...(contextStart>=0?[{start:contextStart,end:contextStart+context.length}]:[]),{start,end}];
  const related=ranges.flatMap(r=>{
   const overlaps=spans.filter(span=>r.end>span.start&&r.start<span.end);
   if(!overlaps.length)return [];
   const from=Math.max(0,Math.min(...overlaps.map(span=>span.start))-r.start);
   const to=Math.min(r.text.length,Math.max(...overlaps.map(span=>span.end))-r.start);
   return [{...r.source,sourceQuote:r.source.sourceQuote.slice(r.starts[from]??0,r.ends[to-1]??r.source.sourceQuote.length)}];
  });if(!related.length)return [];
  let type=({single:'single_choice',multiple:'multiple_choice',judge:'true_false',fill:'fill_blank',short:'short_answer'} as const)[q.type];
  const matchingKeys=key.entries.filter(entry=>entry.number===block.number&&(!entry.section||entry.section===block.section));
  const numberedEntry=block.number!==undefined&&matchingKeys.length===1&&parsed.blocks.filter(b=>b.question&&b.number===block.number&&(!matchingKeys[0].section||b.section===matchingKeys[0].section)).length===1?matchingKeys[0]:undefined;
  const blankIds=[...new Set([...q.stem.matchAll(/【\s*(\d{1,3})\s*】/g)].map(mark=>Number(mark[1])))];
  const blankKeys=blankIds.map(number=>key.brackets.find(entry=>entry.number===number));
  const entry=blankIds.length&&blankKeys.every(entry=>entry)?{number:block.number??0,answer:blankKeys.map(entry=>`【${entry!.number}】${entry!.answer}`).join('\n'),explanation:'',rawText:'',fragments:blankKeys.map(entry=>entry!.rawText)}:numberedEntry;
  const explicit=q.answer||entry?.answer;
  if(!q.options.length&&['对','错'].includes(explicit??''))type='true_false';
  const answer=explicit?(q.type==='single'||q.type==='multiple'?explicit.toUpperCase().match(/[A-H]/g)??[]:[explicit]):[];
  const ref=(s:LearningSource,relation:string)=>({document_version_id:s.documentVersionId,page_id:s.pageId,block_id:s.blockId,bbox:s.bbox,source_quote:frozenQuote(s).slice(0,5000),source_hash:s.sourceHash,relation});
  const refs=related.flatMap(s=>['supports_stem',...(q.answer?['supports_answer']:[])].map(relation=>ref(s,relation)));
  if(entry&&!q.answer){
   const answerSpans=(entry.fragments??[entry.rawText]).flatMap(fragment=>{const at=joined.indexOf(canonical(fragment),end);return at>=0?[{start:at,end:at+canonical(fragment).length}]:[];});
   for(const r of ranges){const overlaps=answerSpans.filter(span=>r.end>span.start&&r.start<span.end);if(!overlaps.length)continue;
    const from=Math.max(0,Math.min(...overlaps.map(span=>span.start))-r.start),to=Math.min(r.text.length,Math.max(...overlaps.map(span=>span.end))-r.start);
    const quote=r.source.sourceQuote.slice(r.starts[from]??0,r.ends[to-1]??r.source.sourceQuote.length);
    refs.push(ref({...r.source,sourceQuote:quote},'supports_answer'));
   }
  }
  const materials=floating.assignments.get(block.id)??[];
  for(const material of materials){const existing=refs.find(ref=>ref.block_id===material.source.blockId&&ref.relation==='supports_stem');if(existing)existing.source_quote=material.source.sourceQuote.slice(0,5000);else refs.push(ref(material.source,'supports_stem'));}
  const figures=[...originalFigures(block,parsed.blocks,visualPages,[...new Set(related.map(s=>s.pageNumber))],floating.reserved),...materials.map(material=>material.figure)];
  if(transcript)q.stem=`听力原文：\n${transcript.body}${placeholder?'':`\n\n${q.stem}`}`;
  const imageChoice=!q.options.length&&/^[A-H]{1,8}$/.test(explicit??'')&&figures.length>0;
  if(imageChoice)type='fill_blank';
  const recognition=[...new Map(related.flatMap(s=>{const value=recognitionOf(s);return value?[[value.pageNumber,value] as const]:[];})).values()];
  // Basic image OCR may flatten formulas and has no line geometry. Recover
  // from the existing enhanced-OCR receipt before supplying an answer; keep
  // the immutable image and source quotes as evidence throughout recovery.
  const unlocatedImage=related.some(source=>!recognitionOf(source)&&fullPage(source.bbox)&&unlocatedImages.has(source.pageId));
  const structuredVisual=recognition.length>0&&/<table\b[\s\S]*?<\/table>/i.test(q.stem)&&!/\b(?:graph|diagram|shape)\b|图形|曲线|几何/i.test(q.stem);
  const embeddedVisuals=[...`${block.contextText??''}\n${block.rawText}`.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match=>match[1]);
  // Bound figures are displayed through the private figure reader; keep any
  // alt text but do not expose an unusable storage-key placeholder in the stem.
  const figureText=(value:string)=>value.replace(/!\[([^\]]*)\]\(([^)]+)\)/g,(markup,alt:string,key:string)=>figures.some(figure=>figure.key===key)?alt:markup);
  const warnings=[...block.warnings,...(figures.length&&!explicit&&!structuredVisual?['visual_answer_required']:[]),
   ...(unlocatedImage&&!explicit?['visual_context_required']:[]),
   ...(embeddedVisuals.some(key=>!figures.some(figure=>figure.key===key))?['embedded_visual_unavailable']:[]),
   ...(entry&&/^[A-H]+$/.test(entry.answer)&&q.options.length<2?['answer_without_options']:[]),
   ...(block.contextMissing||block.listening&&!transcript?['material_context_missing']:[]),
   ...(block.contextText&&canonical(block.contextText).length<80&&/图|表|统计|产量情况/.test(block.contextText)?['visual_context_required']:[]),
   ...(entry&&q.answer&&entry.answer!==q.answer?['source_answer_conflict']:[])].filter(warning=>
    !(warning==='visual_context_required'&&(figures.length||structuredVisual))
    &&!(warning==='material_context_missing'&&!block.listening&&figures.some(f=>f.role==='material'))
    &&!(warning==='answer_without_options'&&imageChoice));
  const draft={type,stem:figureText(block.id.startsWith('heading-exercise-')&&block.contextText?`共同要求：${block.contextText}\n\n${q.stem}`:q.stem),options:q.options.map((text,i)=>({id:String.fromCharCode(65+i),text:figureText(text)})),answer,rubric:{importKey:createHash('sha256').update(`${start}:${end}:${raw}`).digest('hex'),originalOrdinal:ordinal,originalNumber:block.number??null,...(block.section?{originalSection:block.section}:{}),originalWarnings:warnings,...(recognition.length?{originalRecognition:recognition}:{}),...(figures.length?{originalFigures:figures}:{}),...(imageChoice?{originalImageChoice:true}:{}),answerOrigin:answer.length?'source':'missing',gradingMode:['fill_blank','short_answer'].includes(type)?'self':'automatic'},difficulty:3,cognitive_level:'remember',confidence:1,...(q.chapter?{chapter:q.chapter}:{}),...((q.explanation||entry?.explanation)?{explanation:q.explanation||entry?.explanation}:{}),sources:refs};
  const subjective=['fill_blank','short_answer'].includes(type);
  const validation=subjective?null:validateGroundedQuestionDraft(draft);
  const originalValidationIssue=originalStructureIssue(draft.rubric)??(validation&&!validation.ok
   &&(answer.length||validation.issues[0].code!=='invalid_answer')?validation.issues[0].code:null);
  return [{...draft,rubric:{...draft.rubric,originalValidationIssue},eligible:!originalValidationIssue&&(subjective?answer.length>0:validation?.ok===true)}];
 });
}

export type OriginalInventoryItem={ordinal:number;number:number;stem:string;importKey:string|null;pages:number[];issue:string|null};
export function originalInventory(sources:readonly LearningSource[],imports=extractOriginals(sources)):OriginalInventoryItem[]{
 if(!imports.length)return [];
 const unique=originalReadingSources(sources);
  return (headingOriginals(unique,sources)??parseText(originalAnswerKey(unique.map(s=>sourceReadingView(s).readingText).join('\n\n')).body)).blocks.flatMap((block,ordinal)=>{
  const q=imports.find(q=>q.rubric.originalOrdinal===ordinal);
  if(block.number===undefined&&!q)return [];
  if(!q&&block.warnings.includes('no_question_evidence'))return [];
  return [{ordinal,number:block.number??ordinal+1,stem:originalDisplayText((q?.stem??block.rawText).replace(/<[^>]*>/g,' ')).slice(0,240),importKey:q?.rubric.importKey??null,pages:q?[...new Set(q.sources.map(ref=>sources.find(s=>s.pageId===ref.page_id)?.pageNumber).filter((n):n is number=>n!==undefined))]:[],issue:q?q.rubric.originalValidationIssue:'original_parse_incomplete'}];
 });
}
