'use client';
import React,{useContext,useEffect,useMemo,useRef,useState} from 'react';
import type {Editor} from '@tiptap/core';
import {noteHeadings,type NoteHeading} from './note-outline-model';
import {ReadingControls,ReadingNavigation,ReadingAnchorsContext} from './reading-navigation';
import {useNotePages,type NotePageNavigation} from './use-note-pages';

export function NoteOutline({editor,paginated=false,navigationRef,onPageChange,beforeNavigate,onNavigate}:{editor:Editor|null;paginated?:boolean;navigationRef?:React.RefObject<NotePageNavigation|null>;onPageChange?:(index:number)=>void;beforeNavigate?:(position?:number)=>Promise<boolean|number>;onNavigate?:()=>void}){
 const setAnchors=useContext(ReadingAnchorsContext);
 const anchorCallbacks=useRef({beforeNavigate,onNavigate});anchorCallbacks.current={beforeNavigate,onNavigate};
 const [doc,setDoc]=useState(editor?.state.doc);
 const destination=useRef<NoteHeading|null>(null);
 const headings=useMemo(()=>doc?noteHeadings(doc):[],[doc]);
 const pages=useNotePages(editor,doc,paginated,onPageChange,onNavigate);
 useEffect(()=>{if(navigationRef)navigationRef.current={revealBlock:pages.revealBlock,revealPosition:pages.reveal,currentChapter:()=>pages.range};return()=>{if(navigationRef)navigationRef.current=null;};},[navigationRef,pages.revealBlock,pages.reveal,pages.range]);
 useEffect(()=>{
  if(!editor)return;
  setDoc(editor.state.doc);
  const update=()=>setDoc(editor.state.doc);
  editor.on('transaction',update);
  return()=>{editor.off('transaction',update);};
 },[editor]);
 const latest=useRef(pages);latest.current=pages;
 useEffect(()=>{if(!setAnchors)return;setAnchors((headings.length>1?headings:[]).map(heading=>({id:String(heading.position),title:heading.title,depth:heading.depth,onSelect:async()=>{const guard=anchorCallbacks.current;guard.onNavigate?.();const result=guard.beforeNavigate?await guard.beforeNavigate(heading.position):true;if(result===false)return false;const position=typeof result==='number'?result:heading.position;latest.current.reveal(position);const element=editor?.view.nodeDOM(position);if(element instanceof HTMLElement)requestAnimationFrame(()=>requestAnimationFrame(()=>{if(!element.isConnected)return;element.tabIndex=-1;element.focus({preventScroll:true});element.scrollIntoView({block:'start',behavior:'instant'});}));return true;}})));return()=>setAnchors([]);},[setAnchors,headings,editor]);
 if(headings.length<2||setAnchors)return null;
 const navigate=async(heading:NoteHeading)=>{
  onNavigate?.();const result=beforeNavigate?await beforeNavigate(heading.position):true;if(result===false)return false;
  const target={...heading,position:typeof result==='number'?result:heading.position};latest.current.reveal(target.position);destination.current=target;return true;
 };
 const chapters=pages.paginated?pages.chapters.map(chapter=>chapter.heading):[headings[0]],ids=new Set(chapters.map(heading=>heading.position));
 const anchors=headings.filter(heading=>!ids.has(heading.position)).map(heading=>({id:String(heading.position),title:heading.title,depth:heading.depth,chapterId:String((pages.paginated?pages.chapters.find(chapter=>heading.position>=chapter.from&&heading.position<chapter.to)?.heading:chapters[0])?.position??chapters[0].position),onSelect:()=>navigate(heading)}));
 return <ReadingControls><ReadingNavigation items={chapters.map(heading=>({id:String(heading.position),title:heading.title}))} selected={String(pages.paginated?chapters[pages.index].position:chapters[0].position)} onSelect={id=>navigate(chapters.find(heading=>String(heading.position)===id)!)} anchors={anchors} onOpenChange={open=>{if(open)destination.current=null;}} onCloseAutoFocus={event=>{
  const target=destination.current;destination.current=null;if(!target||!editor||editor.isDestroyed)return;
  const element=editor.view.nodeDOM(target.position);if(!(element instanceof HTMLElement))return;event.preventDefault();
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(editor.isDestroyed||!element.isConnected)return;element.tabIndex=-1;element.focus({preventScroll:true});element.scrollIntoView({block:'start',behavior:'instant'});}));
 }}/></ReadingControls>;
}
