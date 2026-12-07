'use client';
import {useUiText} from '@/i18n/text';

import React,{useContext,useEffect,useRef} from 'react';
import {CourseLoading,CourseReadRecovery} from './common';
import {SourceOrganizationToolbar,type SourceOrganizationToolbarProps} from './source-organization-toolbar';
import {SourceReadingAnchorsContext} from './reading-navigation';

/** One reading surface for documents, classroom transcripts and media transcripts. */
export function SourceReadingView({organization,label='原文正文',loading=false,empty=false,error='',onRetry,notice,children}:{organization:SourceOrganizationToolbarProps;label?:string;loading?:boolean;empty?:boolean;error?:string;onRetry:()=>Promise<unknown>;notice?:React.ReactNode;children:React.ReactNode}){
 const uiText = useUiText();

 const body=useRef<HTMLElement>(null),setItems=useContext(SourceReadingAnchorsContext)?.setItems;
 useEffect(()=>{
  if(!setItems||!body.current)return;const root=body.current;
  const update=()=>{const headings=Array.from(root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).filter(h=>h.textContent?.trim()),level=Math.min(...headings.map(h=>Number(h.tagName.slice(1))));setItems(headings.map((heading,index)=>({id:`source:${index}`,title:heading.textContent!.trim(),depth:Number(heading.tagName.slice(1))-level,onSelect:()=>{requestAnimationFrame(()=>requestAnimationFrame(()=>{if(!heading.isConnected)return;heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'start',behavior:'instant'});}));}})));};
  update();const observer=new MutationObserver(update);observer.observe(root,{childList:true,subtree:true,characterData:true});return()=>{observer.disconnect();setItems([]);};
 },[setItems]);
 return <section className="source-reading">
  <SourceOrganizationToolbar {...organization}/>
  <CourseReadRecovery message={uiText.error(error)} onRetry={onRetry}/>
  {notice&&<div className="source-reading-notice" role="status">{notice}</div>}
  <article ref={body} className="source-reading-surface note-document" aria-label={label} aria-busy={loading||undefined}>{loading?<CourseLoading label={uiText("正在读取原文…")}/>:empty?<p className="source-reading-empty" role="status">{uiText("原文尚未就绪。")}</p>:children}</article>
 </section>;
}
