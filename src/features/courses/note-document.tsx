'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useMemo,useRef,useState} from 'react';
import {useEditor,EditorContent} from '@tiptap/react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {noteClientExtensions} from './note-visual-view';
import {notePresentationAttributes} from './note-presentation';
import type {CourseSource,NoteNode} from './model';
import {withoutEmptyNoteText} from './note-content';
import {NoteOutline} from './note-outline';

export function NoteDocument({content,presentation,sources=[],onSource,label='笔记正文',sourceControl=true,sourcesVisible,streaming=false,showOutline=true}:{content:NoteNode;presentation?:unknown;sources?:CourseSource[];onSource?:(source:CourseSource)=>void;label?:string;sourceControl?:boolean;sourcesVisible?:boolean;streaming?:boolean;showOutline?:boolean}){
 const uiText = useUiText();

 const document=useMemo(()=>withoutEmptyNoteText(content),[content]);
 const [showSources,setShowSources]=useState(false),[source,setSource]=useState<CourseSource>();
 const latest=useRef({sources,onSource});latest.current={sources,onSource};
 const editor=useEditor({extensions:noteClientExtensions(),immediatelyRender:false,editable:false,content:document,editorProps:{attributes:{class:'v2-note-editor note-document','aria-label':uiText(label)},handleClick:(_view,_pos,event)=>{
  const id=(event.target as HTMLElement).closest('[data-source-id]')?.getAttribute('data-source-id'),found=latest.current.sources.find(s=>s.id===id);
  if(!found)return false;if(latest.current.onSource)latest.current.onSource(found);else setSource(found);return true;
 }}});
 useEffect(()=>{if(!editor)return;if(!streaming){editor.commands.setContent(document,{emitUpdate:false});return;}const next=editor.schema.nodeFromJSON(document),previous=editor.state.doc;let index=0,position=0;while(index<previous.childCount&&index<next.childCount&&previous.child(index).eq(next.child(index))){position+=previous.child(index).nodeSize;index++;}if(previous.eq(next))return;editor.view.dispatch(editor.state.tr.replaceWith(position,previous.content.size,next.content.cut(position)).setMeta('addToHistory',false));},[editor,document,streaming]);
 return <div className="note-document-frame" data-note-sources={(sourcesVisible??showSources)?'visible':'hidden'} {...notePresentationAttributes(presentation)}>
  {sourceControl&&sources.length>0&&<Button className="note-source-toggle" variant="ghost" size="sm" aria-pressed={showSources} onClick={()=>setShowSources(v=>!v)}>{showSources?uiText("隐藏来源"):uiText("显示来源")}</Button>}
  {!streaming&&showOutline&&<NoteOutline editor={editor} paginated/>}
  <EditorContent editor={editor}/>
  <Dialog open={!!source} onOpenChange={open=>{if(!open)setSource(undefined);}}><DialogContent><DialogTitle>{source?.title??uiText("来源")}</DialogTitle><DialogDescription>{source?.startMs!=null?uiText("录音 {v0}:{v1}", {v0: String(Math.floor(source.startMs/60000)),v1: String(String(Math.floor(source.startMs/1000)%60).padStart(2,'0'))}):uiText("第 {v0} 页", {v0: String(source?.page??1)})}</DialogDescription><p className="learning-source-quote">{source?.text}</p></DialogContent></Dialog>
 </div>;
}
