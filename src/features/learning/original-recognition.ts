import type {LearningSource} from './material-batches';
export type OriginalRecognition={pageNumber:number;irSha256:string;text:string};
export type RecognizedOriginalSource=LearningSource&{originalRecognition?:{pageNumber:number;irSha256:string};frozenSourceQuote?:string};
/** A reading projection of an independently retained external OCR receipt.
 * Existing block hashes/quotes remain the references; never rewrite the IR. */
export function originalRecognitionSources(sources:readonly LearningSource[],recognitions:readonly OriginalRecognition[]):RecognizedOriginalSource[]{
 const replacements=new Map(recognitions.filter(r=>/^[a-f0-9]{64}$/.test(r.irSha256)&&r.text.trim()).map(r=>[r.pageNumber,r]));
 const emitted=new Set<number>();
 return sources.flatMap(source=>{
  const evidence=replacements.get(source.pageNumber);if(!evidence)return [source];
  if(source.blockType==='image'&&source.imageObjectKey)return [source];
  if(emitted.has(source.pageNumber))return [];emitted.add(source.pageNumber);
  const anchor=sources.filter(s=>s.pageId===source.pageId&&s.blockType!=='image').sort((a,b)=>b.sourceQuote.length-a.sourceQuote.length)[0]??source;
  return [{...anchor,blockType:'text',sourceQuote:tableReadingOrder(restoreQuestionBoundaries(restoreNestedMarkers(evidence.text,sources.filter(s=>s.pageId===source.pageId&&s.blockType!=='image')),sources.filter(s=>s.pageId===source.pageId&&s.blockType!=='image'))),frozenSourceQuote:anchor.sourceQuote,originalRecognition:{pageNumber:evidence.pageNumber,irSha256:evidence.irSha256}}];
 });
}
export function recognitionOf(source:LearningSource){return (source as RecognizedOriginalSource).originalRecognition;}
export function frozenQuote(source:LearningSource){return (source as RecognizedOriginalSource).frozenSourceQuote??source.sourceQuote;}

/** Provider tables can precede their first numbered prompt on the same page.
 * Move only that exact prefix table into the prompt's reading projection. */
function tableReadingOrder(text:string){
 return text.replace(/(<table\b[^>]*>[\s\S]*?<\/table>)\s*(\d{1,3}[.、]\s*[^\n]+)/i,(_,table,question)=>question+'\n'+table+'\n');
}

/** Reuse frozen numbering anchors when the provider joins a choice value and
 * the next prompt (e.g. 128 + 11). Do not infer new question numbers. */
function restoreQuestionBoundaries(text:string,sources:readonly LearningSource[]){
 const normalized=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
 const positions:number[]=[];let canonical='';
 for(let at=0;at<text.length;at++){const value=normalized(text[at]);for(const char of value){canonical+=char;positions.push(at);}}
 const breaks=new Set<number>();
 for(const line of sources.flatMap(s=>s.sourceQuote.split('\n'))){
  if(line.trim().length<=40&&/^(?:[一二三四五六七八九十]+[、.]|第[一二三四五六七八九十0-9]+部分)/.test(line.trim())){
   const heading=normalized(line),at=canonical.indexOf(heading);
   if(heading.length>=3&&at>=0&&canonical.indexOf(heading,at+1)<0){breaks.add(positions[at]);breaks.add(positions[at+heading.length-1]+1);}
  }
  const marker=line.normalize('NFKC').match(/^\s*(\d{1,3})[.、)]\s*(.+)/);
  if(!marker||/^\d+(?:\.\d+)+/.test(marker[2]))continue;
  const content=normalized(marker[2]);
  const prefix=[48,32,24,18,12,10,8,6,4].map(length=>content.slice(0,length)).find(value=>value.length>=4&&/[a-z\p{Script=Han}]/u.test(value)&&canonical.indexOf(value)>=0&&canonical.indexOf(value,canonical.indexOf(value)+1)<0);
  if(!prefix)continue;const at=canonical.indexOf(prefix);
  const start=positions[at],before=text.slice(Math.max(0,start-20),start);
  const number=before.match(new RegExp(marker[1]+'[.．、)]\\s*$'));
  if(number)breaks.add(start-before.length+number.index!);
 }
 return [...breaks].sort((a,b)=>b-a).reduce((result,at)=>result.slice(0,at)+'\n'+result.slice(at),text);
}

function restoreNestedMarkers(text:string,sources:readonly LearningSource[]){
 const normalize=(value:string)=>value.normalize('NFKC').replace(/\s/g,'');
 const edits:Array<{start:number;end:number;text:string}>=[];
 const positions:number[]=[];let compact='';
 for(let at=0;at<text.length;at++)for(const char of normalize(text[at])){compact+=char;positions.push(at);}
 for(const line of sources.flatMap(s=>s.sourceQuote.split('\n'))){
  const native=line.normalize('NFKC').match(/^\s*\((\d{1,2})\)\s*(.+)/);if(!native)continue;
  const prefix=[12,8,6,4].map(n=>normalize(native[2]).slice(0,n)).find(value=>value.length>=4&&compact.indexOf(value)>=0&&compact.indexOf(value,compact.indexOf(value)+1)<0);if(!prefix)continue;
  const at=positions[compact.indexOf(prefix)],before=text.slice(Math.max(0,at-20),at);
  const marker=before.match(new RegExp('(?:[（(]'+native[1]+'[）)]|'+native[1]+'[.、)]?)\\s*$'));
  if(marker)edits.push({start:at-before.length+marker.index!,end:at,text:'\n('+native[1]+') '});
 }
 return edits.sort((a,b)=>b.start-a.start).reduce((result,edit)=>result.slice(0,edit.start)+edit.text+result.slice(edit.end),text);
}
