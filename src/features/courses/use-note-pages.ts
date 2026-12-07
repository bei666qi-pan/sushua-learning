'use client';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Editor} from '@tiptap/core';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {noteChapters,type NoteChapter} from './note-outline-model';

export type NotePageNavigation={revealBlock:(index:number)=>void;revealPosition:(position:number)=>void;currentChapter:()=>NoteChapter|null};

/** ProseMirror decorations change the reading view, never the saved document or editor history. */
export function useNotePages(editor:Editor|null,doc:ProseMirrorNode|undefined,enabled:boolean,onChange?:(index:number)=>void,onNavigate?:()=>void){
 const chapters=useMemo(()=>doc?noteChapters(doc):[],[doc]);
 const [page,setPage]=useState(0),range=useRef<NoteChapter|null>(null);
 const index=Math.min(page,Math.max(0,chapters.length-1)),paginated=enabled&&chapters.length>1;
 const apply=useCallback((chapter:NoteChapter|null)=>{
  range.current=chapter;
  if(!editor||editor.isDestroyed)return;
  editor.view.updateState(editor.state);
  if(chapter)editor.view.dom.dataset.noteChapterLast=String(chapter.to===editor.state.doc.content.size);
  else delete editor.view.dom.dataset.noteChapterLast;
 },[editor]);
 useEffect(()=>{
  if(!editor||!paginated)return;
  const key=new PluginKey('noteReadingPages');
  editor.registerPlugin(new Plugin({key,props:{decorations(state){
   const current=range.current;if(!current)return DecorationSet.empty;
   const hidden:Decoration[]=[];
   state.doc.forEach((node,position)=>{if(position<current.from||position>=current.to)hidden.push(Decoration.node(position,position+node.nodeSize,{class:'note-reader-hidden'}));});
   return DecorationSet.create(state.doc,hidden);
  }}}));
  return()=>{range.current=null;if(!editor.isDestroyed){editor.unregisterPlugin(key);delete editor.view.dom.dataset.noteChapterLast;}};
 },[editor,paginated]);
 useEffect(()=>{apply(paginated?chapters[index]:null);onChange?.(paginated?index:0);},[paginated,chapters,index,apply,onChange]);
 const show=useCallback((next:number,scroll=true)=>{
  if(!editor||!paginated||next<0||next>=chapters.length)return;
  if(scroll)onNavigate?.();
  const chapter=chapters[next];apply(chapter);setPage(next);
  if(scroll){
   const target=editor.view.nodeDOM(chapter.heading.position);
   if(target instanceof HTMLElement){target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:'start',behavior:'instant'});}
  }
 },[editor,paginated,chapters,apply,onNavigate]);
 const reveal=useCallback((position:number)=>{
  const next=chapters.findIndex(chapter=>position>=chapter.from&&position<chapter.to);
  if(next>=0)show(next,false);
 },[chapters,show]);
 const revealBlock=useCallback((block:number)=>{if(!doc)return;let position=0;doc.forEach((_,offset,index)=>{if(index===block)position=offset;});reveal(position);},[doc,reveal]);
 useEffect(()=>{
  if(!editor||!paginated)return;
  const root=editor.view.dom;let start:{id:number;x:number;y:number}|undefined;
  const down=(event:PointerEvent)=>{
   if(event.pointerType!=='touch'||(event.target as HTMLElement).closest('a,button,input,textarea,select,pre,.tableWrapper,.note-visual,.learning-visual')||window.getSelection()?.toString())return;
   start={id:event.pointerId,x:event.clientX,y:event.clientY};
  };
  const up=(event:PointerEvent)=>{const origin=start;start=undefined;if(!origin||event.pointerId!==origin.id||window.getSelection()?.toString())return;const x=event.clientX-origin.x,y=event.clientY-origin.y;if(Math.abs(x)>=60&&Math.abs(x)>Math.abs(y)*1.5)show(index+(x<0?1:-1));};
  const cancel=()=>{start=undefined;};
  root.addEventListener('pointerdown',down);root.addEventListener('pointerup',up);root.addEventListener('pointercancel',cancel);
  return()=>{root.removeEventListener('pointerdown',down);root.removeEventListener('pointerup',up);root.removeEventListener('pointercancel',cancel);};
 },[editor,paginated,index,show]);
 return {chapters,index,paginated,show,reveal,revealBlock,range:paginated?chapters[index]:null};
}
