import {createHash,type Hash} from 'node:crypto';
import {buildChunks} from '@/features/learning/chunking';
import type {CourseSource} from './model';

export type NoteSource=CourseSource&{blockType?:string;headingLevel?:number;readingOrder?:number};
export type NoteCursor={source:number;offset:number};
export type NotePart={sources:NoteSource[];cursor:NoteCursor;chars:number;topic:string;title:string};
export const EMPTY_NOTE_CURSOR:NoteCursor={source:0,offset:0};

/** Hash a continuous prefix independently of the sizes of its processing batches. */
export function hashNoteRange(hash:Hash,sources:readonly NoteSource[],from:NoteCursor,to:NoteCursor){
 for(let i=from.source;i<=to.source&&i<sources.length;i++){
  const source=sources[i],start=i===from.source?from.offset:0,end=i===to.source?to.offset:source.text.length;
  if(end<=start)continue;
  if(start===0)hash.update(JSON.stringify([source.id,source.workspaceId,source.documentVersionId,source.title,source.page,source.startMs,source.blockType,source.headingLevel])+'\0');
  hash.update(source.text.slice(start,end));if(end===source.text.length)hash.update('\0');
 }
 return hash;
}
export function notePrefixHash(sources:readonly NoteSource[],cursor:NoteCursor){
 if(!Number.isSafeInteger(cursor.source)||cursor.source<0||cursor.source>sources.length||!Number.isSafeInteger(cursor.offset)||cursor.offset<0||cursor.offset>=(sources[cursor.source]?.text.length??1)||cursor.source===sources.length&&cursor.offset!==0)throw Error('sources_not_ready');
 return hashNoteRange(createHash('sha256'),sources,EMPTY_NOTE_CURSOR,cursor);
}

/** Reuse the document's existing heading interpretation, without using its sampling policy. */
export function noteTopics(sources:readonly NoteSource[]){
 const topics=new Map<string,Array<{start:number;end:number;topic:string;title:string}>>();
 const chunks=buildChunks(sources.map((source,index)=>({blockId:source.id,pageNumber:source.page,readingOrder:index,text:source.text,blockType:source.blockType,headingLevel:source.headingLevel})),{documentVersionId:sources[0]?.documentVersionId??''});
 const roots=new Set(chunks.flatMap(c=>c.chapterPath?.[0]?[c.chapterPath[0]]:[])),children=new Set(chunks.flatMap(c=>c.chapterPath?.[1]?[c.chapterPath[1]]:[]));
 const bookTitle=roots.size===1&&children.size>1;
 for(const chunk of chunks){const path=chunk.chapterPath?.filter(Boolean)??[];if(!path.length)continue;const selected=path.slice(0,bookTitle?2:1);for(const fragment of chunk.fragments??[]){const spans=topics.get(fragment.blockId)??[];spans.push({...fragment,topic:chunk.chapterIndex+':'+selected.join('\u001f'),title:selected.at(-1)!.replace(/^#+\s*/, '')});topics.set(fragment.blockId,spans);}}
 return topics;
}

function textEnd(text:string,start:number,limit:number){
 let end=Math.min(text.length,start+limit);
 if(end===text.length)return end;
 const prefix=text.slice(start,end),paragraph=prefix.lastIndexOf('\n\n'),sentence=Math.max(prefix.lastIndexOf('。'),prefix.lastIndexOf('！'),prefix.lastIndexOf('？'),prefix.lastIndexOf('. '));
 const boundary=paragraph>=0?paragraph+2:sentence>=0?sentence+1:-1;
 if(boundary>0)return start+boundary;
 // One long sentence is a single learning unit. A smaller budget must not cut it in half.
 if(limit<12000)return start;
 if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
 return end;
}
export function nextNotePart(sources:readonly NoteSource[],from:NoteCursor,topics:ReturnType<typeof noteTopics>,limit=12000):NotePart|undefined{
 const selected:NoteSource[]=[];let chars=0,cursor={...from},topic='',title='';
 const headingsOnly=()=>selected.every(s=>s.blockType==='heading'||/^#{1,6}[ \t]+[^\n]+$/.test(s.text.trim()));
 while(cursor.source<sources.length){
  const index=cursor.source,source=sources[index],start=cursor.offset,spans=topics.get(source.id)??[],current=spans.find(span=>span.start<=start&&span.end>start);
  if(selected.length&&current?.topic&&topic&&current.topic!==topic&&!headingsOnly())break;
  if(!selected.length||headingsOnly()){topic=current?.topic??'';title=current?.title??'';}
  const atomic=['table','formula','list','image'].includes(source.blockType??'');
  const boundary=spans.find(span=>span.start>start&&span.topic!==current?.topic)?.start??source.text.length;
  const available=Math.min(limit-chars,boundary-start);
  const sectionBoundary=boundary<source.text.length&&available===boundary-start;
  const end=atomic?(source.text.length-start<=available?source.text.length:start):sectionBoundary?boundary:textEnd(source.text,start,available);
  if(end===start)break;
  selected.push({...source,text:source.text.slice(start,end)});chars+=end-start;
  cursor=end===source.text.length?{source:index+1,offset:0}:{source:index,offset:end};
  if(chars>=limit||selected.length>=128||end<source.text.length&&!(end===boundary&&headingsOnly()))break;
 }
 return selected.length&&!(headingsOnly()&&cursor.source<sources.length)?{sources:selected,cursor,chars,topic,title}:undefined;
}

export const NOTE_CHAPTER_BYTES=1_500_000;
/** Split at real document nodes only; callers keep these pages under one logical chapter. */
export function noteChapterPages<T>(nodes:readonly T[],size:(nodes:T[])=>number,maxBytes=NOTE_CHAPTER_BYTES):T[][]{
 const pages:T[][]=[];let page:T[]=[];
 for(const node of nodes){if(size([node])>maxBytes)throw Error('note_block_too_large');if(page.length&&size([...page,node])>maxBytes){pages.push(page);page=[];}page.push(node);}
 if(page.length)pages.push(page);return pages;
}
