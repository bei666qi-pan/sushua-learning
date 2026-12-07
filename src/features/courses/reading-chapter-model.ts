import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type {CourseSource,NoteNode} from './model';

export type ReadingSource=CourseSource&{blockType:string;headingLevel?:number;sourceHash:string};
export type ReadingAnchor={blockId:string;offset:number};
export type ReadingChapter={id:string;title:string;start:ReadingAnchor;end:ReadingAnchor};
export type ReadingDirectory={id:string;documentVersionId:string;fingerprint:string;chapters:ReadingChapter[];state:'pending'|'ready'|'failed';jobId?:string;errorCode?:string;resumeRequestId?:string};
export type ReadingUnit={id:number;blockId:string;start:number;end:number;text:string;heading?:{level:number;title:string}};

type SyntaxNode={type:string;value?:string;depth?:number;children?:SyntaxNode[];position?:{start:{offset?:number};end:{offset?:number}}};
const markdownSyntax=unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const syntaxText=(node:SyntaxNode):string=>node.value??node.children?.map(syntaxText).join('')??'';
/** Use the existing Markdown ecosystem for structural boundaries, retaining exact raw offsets. */
export function readingUnits(sources:readonly ReadingSource[]):ReadingUnit[]{
 const units:ReadingUnit[]=[],sentences=new Intl.Segmenter('zh',{granularity:'sentence'});
 const emit=(source:ReadingSource,start:number,end:number,heading?:ReadingUnit['heading'])=>{if(end>start)units.push({id:units.length,blockId:source.id,start,end,text:source.text.slice(start,end),...(heading?{heading}:{})});};
 for(const source of sources){
  if(['table','formula','list','image','code'].includes(source.blockType)){emit(source,0,source.text.length);continue;}
  if(source.blockType==='heading'){emit(source,0,source.text.length,{level:source.headingLevel??1,title:source.text.trim().replace(/^#+\s*/, '')});continue;}
  const nodes=(markdownSyntax.parse(source.text) as SyntaxNode).children??[];
  if(!nodes.length){emit(source,0,source.text.length);continue;}
  nodes.forEach((node,index)=>{
   const start=index===0?0:node.position?.start.offset??0,end=nodes[index+1]?.position?.start.offset??source.text.length;
   if(node.type==='heading'){emit(source,start,end,{level:node.depth??1,title:syntaxText(node)});return;}
   if(node.type!=='paragraph'){emit(source,start,end);return;}
   // Honor explicit plain-text chapter lines; code/table/list/math nodes never reach this branch.
   const markers=[...source.text.slice(start,end).matchAll(/^(第[0-9一二三四五六七八九十百零〇]+章[^\n]*|Chapter[ \t]+[0-9]+[^\n]*)$/gim)];
   if(markers.length){let offset=start;for(const match of markers){const at=start+match.index!;emit(source,offset,at);const to=at+match[0].length;emit(source,at,to,{level:1,title:match[0]});offset=to;}emit(source,offset,end);return;}
   const protectedRanges=(node.children??[]).filter(n=>n.type!=='text'&&n.position).map(n=>({start:n.position!.start.offset??0,end:n.position!.end.offset??0}));
   let from=start;
   for(const sentence of sentences.segment(source.text.slice(start,end))){const to=start+sentence.index+sentence.segment.length;if(to-from>=1000&&!protectedRanges.some(r=>to>r.start&&to<r.end)){emit(source,from,to);from=to;}}
   emit(source,from,end);
  });
 }
 return units;
}

export function explicitChapterStarts(units:readonly ReadingUnit[]){
 const headings=units.filter(u=>u.heading),first=headings[0];
 if(!first)return [];
 const level=first.heading!.level,peers=headings.filter(u=>u.heading!.level===level);
 const childLevels=headings.filter(u=>u.heading!.level>level).map(u=>u.heading!.level);
 const child=childLevels.length?Math.min(...childLevels):undefined;
 const book=peers.length===1&&child!==undefined&&headings.filter(u=>u.heading!.level===child).length>1;
 return headings.filter(u=>u.heading!.level===(book?child:level)).map(u=>({unit:u.id,title:u.heading!.title.slice(0,200)}));
}

export function chaptersFromStarts(units:readonly ReadingUnit[],starts:readonly {unit:number;title:string}[],id:(ordinal:number)=>string):ReadingChapter[]{
 if(!units.length||!starts.length)throw Error('reading_chapters_invalid');
 let previous=-1;
 for(const start of starts){if(!Number.isSafeInteger(start.unit)||!units[start.unit]||start.unit<=previous||typeof start.title!=='string'||!start.title.trim()||start.title.length>200)throw Error('reading_chapters_invalid');previous=start.unit;}
 return starts.map((start,index)=>{const from=units[index===0?0:start.unit],next=starts[index+1],to=next?units[next.unit]:units.at(-1)!;return {id:id(index),title:start.title.trim(),start:{blockId:from.blockId,offset:from.start},end:{blockId:to.blockId,offset:next?to.start:to.end}};});
}

export function chapterSources(sources:readonly ReadingSource[],chapter:ReadingChapter):ReadingSource[]{
 const first=sources.findIndex(s=>s.id===chapter.start.blockId),last=sources.findIndex(s=>s.id===chapter.end.blockId);
 if(first<0||last<first)throw Error('reading_chapters_invalid');
 return sources.slice(first,last+1).flatMap((source,index)=>{const start=index===0?chapter.start.offset:0,end=source.id===chapter.end.blockId?chapter.end.offset:source.text.length;if(start<0||end>source.text.length||end<start)throw Error('reading_chapters_invalid');return end===start?[]:[{...source,text:source.text.slice(start,end)}];});
}

export type NoteAssignment={node:number;chapter:string};
/** Model output only assigns immutable top-level nodes. It cannot rewrite or omit one. */
export function assignNoteNodes(nodes:readonly NoteNode[],assignments:readonly NoteAssignment[],chapters:readonly ReadingChapter[]){
 const allowed=new Set(chapters.map(c=>c.id)),seen=new Set<number>(),groups=new Map(chapters.map(c=>[c.id,[] as NoteNode[]]));
 for(const item of assignments){if(!Number.isSafeInteger(item.node)||!nodes[item.node]||seen.has(item.node)||!allowed.has(item.chapter))throw Error('reading_alignment_invalid');seen.add(item.node);}
 if(seen.size!==nodes.length)throw Error('reading_alignment_invalid');
 const byNode=new Map(assignments.map(a=>[a.node,a.chapter]));
 nodes.forEach((node,index)=>groups.get(byNode.get(index)!)!.push(node));
 return groups;
}
export function nodeText(node:NoteNode):string{return node.text??node.content?.map(nodeText).join('')??'';}

export function directoryTopics(sources:readonly CourseSource[],chapters:readonly ReadingChapter[]){
 const topics=new Map<string,Array<{start:number;end:number;topic:string;title:string}>>();
 for(const chapter of chapters){
  const first=sources.findIndex(s=>s.id===chapter.start.blockId),last=sources.findIndex(s=>s.id===chapter.end.blockId);
  for(let i=Math.max(0,first);i<=last&&i<sources.length;i++){const source=sources[i],start=i===first?chapter.start.offset:0,end=i===last?chapter.end.offset:source.text.length;if(end<=start)continue;const spans=topics.get(source.id)??[];spans.push({start,end,topic:chapter.id,title:chapter.title});topics.set(source.id,spans);}
 }
 return topics;
}
