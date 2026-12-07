'use client';
import {useUiText} from '@/i18n/text';
import {LocalizedLoading} from '@/i18n/loading-text';

import React,{useEffect,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {ReactNodeViewRenderer,NodeViewWrapper,type NodeViewProps} from '@tiptap/react';
import {noteExtensions} from './note-schema';
import type {NodeViewRenderer,Extensions} from '@tiptap/core';
import {NoteProcessPresentation} from './note-process-presentation';
const VisualPanel=dynamic(()=>import('./note-visual-panel').then(m=>m.NoteVisualPanel),{ssr:false,loading:()=> <LocalizedLoading className="note-visual-loading" text="正在加载图解…"/>});

function NoteVisualView({node,editor,getPos}:NodeViewProps){
 const uiText = useUiText();

 const ref=useRef<HTMLDivElement>(null),[visible,setVisible]=useState(false),[loaded,setLoaded]=useState(false);
 useEffect(()=>{const target=ref.current;if(!target)return;if(typeof IntersectionObserver==='undefined'){setVisible(true);setLoaded(true);return;}const observer=new IntersectionObserver(([entry])=>{setVisible(entry.isIntersecting);if(entry.isIntersecting)setLoaded(true);},{rootMargin:'120px'});observer.observe(target);return()=>observer.disconnect();},[]);
 const attrs=node.attrs;
 return <NodeViewWrapper ref={ref} className="note-visual" contentEditable={false} data-note-visual={attrs.visualId}>
  {loaded&&attrs.visualId&&attrs.workspaceId?<VisualPanel visible={visible} workspaceId={attrs.workspaceId} id={attrs.visualId} title={attrs.title} description={attrs.description}/>:<div className="note-visual-placeholder"><strong>{attrs.title}</strong><p>{attrs.visualId?uiText("图解将在这里加载。"):attrs.description}</p></div>}
  <div className="note-visual-sources">{(attrs.sourceIds as string[]).map((id,index)=><button key={id} type="button" className="v2-inline-citation" data-source-id={id} aria-label={uiText("查看图解来源 {v0}", {v0: String(attrs.citations[index]??index+1)})} onClick={event=>{const position=getPos();if(typeof position==='number')editor.view.someProp('handleClick',handler=>handler(editor.view,position,event.nativeEvent));}}>[{attrs.citations[index]??index+1}]</button>)}</div>
 </NodeViewWrapper>;
}

export function noteClientExtensions():Extensions{return [...noteExtensions().map(extension=>extension.name==='noteVisual'?extension.extend({addNodeView(){return ReactNodeViewRenderer(NoteVisualView) as NodeViewRenderer;}}):extension),NoteProcessPresentation];}
