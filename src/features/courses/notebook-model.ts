import {COURSE_LIMITS} from './progressive-model';
import {uuid} from '../annotations/model';
import {clipMarkerText, type ClassMarker, type LiveNote} from './live-notes';
import type {NoteNode} from './model';
import {parsePresentation} from './note-presentation';

export type NotebookCard={id:string;kind:'text'|'ink';seconds:number;sequence?:number;quote:string;text:string};
export type Notebook={id:string;version:number;cards:NotebookCard[];recordingId?:string};
export function newNotebookCard(input:{id:string;seconds:number;sequence?:number;quote?:string;kind:NotebookCard['kind']}):NotebookCard {
 return {...input,seconds:Math.max(0,Math.min((COURSE_LIMITS.durationMs/1000),input.seconds)),quote:(input.quote??'').slice(0,2000),text:''};
}
export function validNotebookCards(value:unknown):value is NotebookCard[] {
 if(!Array.isArray(value)||value.length>200)return false;
 const ids=new Set<string>();
 return value.every(card=>{
  if(!card||typeof card!=='object'||!uuid(card.id)||ids.has(card.id))return false;
  ids.add(card.id);
  return ['text','ink'].includes(card.kind)&&Number.isFinite(card.seconds)&&card.seconds>=0&&card.seconds<=(COURSE_LIMITS.durationMs/1000)
   &&(card.sequence===undefined||Number.isSafeInteger(card.sequence)&&card.sequence>=0&&card.sequence<=7200)
   &&typeof card.quote==='string'&&card.quote.length<=2000&&typeof card.text==='string'&&card.text.length<=2000;
 });
}
export function toggleLineMarker(markers:ClassMarker[],line:LiveNote,type:ClassMarker['type'],id:string):ClassMarker[] {
 const existing=markers.find(m=>m.type===type&&m.sequence===line.sequence);
 return existing?markers.filter(m=>m.id!==existing.id):[...markers,{id,type,seconds:line.startSeconds,sequence:line.sequence,text:clipMarkerText(line.text)||'正在转写…'}];
}
export function candidateBody(original:Record<string,unknown>,candidate:Record<string,unknown>):Record<string,unknown> {
 const quotes=[...new Set([...(Array.isArray(original.retainedHighlights)?original.retainedHighlights.filter((q):q is string=>typeof q==='string'):[]),...noteHighlights(original.content as NoteNode)])].slice(0,200);
 return {...original,...(candidate.noteSettings?{settings:candidate.noteSettings}:{}),...(candidate.presentation?{presentation:parsePresentation(candidate.presentation)}:{}),originalContent:original.content,originalPresentation:original.presentation,content:restoreHighlights(candidate.content as NoteNode,quotes),...(quotes.length?{retainedHighlights:quotes}:{}),contentFormat:'tiptap-markdown-v1'};
}
export function noteHighlights(node:NoteNode|undefined):string[]{
 if(!node)return [];
 const own=node.type==='text'&&node.marks?.some(m=>m.type==='highlight')&&node.text?[node.text.slice(0,2000)]:[];
 return [...own,...(node.content??[]).flatMap(noteHighlights)].slice(0,200);
}
function restoreHighlights(node:NoteNode,quotes:string[]):NoteNode {
 if(!node)return node;
 function visit(child:NoteNode):NoteNode[]{
  if(child.type==='text'&&child.text&&quotes.length){
   const ranges:Array<[number,number]>=[];
   for(const quote of [...quotes].filter(Boolean).sort((a,b)=>b.length-a.length)){
    let offset=0,index:number;while((index=child.text.indexOf(quote,offset))>=0){const end=index+quote.length;if(!ranges.some(([a,b])=>a<end&&b>index))ranges.push([index,end]);offset=end;}
   }
   if(!ranges.length)return [child];ranges.sort((a,b)=>a[0]-b[0]);const out:NoteNode[]=[];let cursor=0;
   for(const [start,end] of ranges){if(start>cursor)out.push({...child,text:child.text.slice(cursor,start)});out.push({...child,text:child.text.slice(start,end),marks:[...(child.marks??[]).filter(m=>m.type!=='highlight'),{type:'highlight'}]});cursor=end;}
   if(cursor<child.text.length)out.push({...child,text:child.text.slice(cursor)});return out;
  }
  return [{...child,...(child.content?{content:child.content.flatMap(visit)}:{})}];
 }
 return visit(node)[0];
}
export function isPublishedNote(artifact:{kind:string;body:Record<string,unknown>}) {
 return artifact.kind==='note'&&artifact.body.noteRole!=='organization-preview';
}
export function notebookContext(cards:NotebookCard[]) {
 return JSON.stringify(cards.filter(c=>c.kind==='text'&&c.text.trim()).map(c=>({seconds:c.seconds,quote:c.quote,text:c.text}))).slice(0,16000);
}
