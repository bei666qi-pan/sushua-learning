'use client';
import {useEffect,useRef,useState} from 'react';
import type {Editor} from '@tiptap/react';
/** Apply after a completed mouse/touch/keyboard selection without moving its endpoints. */
export function useHighlightBrush(editor:Editor|null,busy:boolean){
 const [armed,setArmed]=useState(false),enabled=useRef(false);enabled.current=armed&&!busy;
 useEffect(()=>{
  if(!editor||editor.isDestroyed)return;let dragging=false,frame=0;
  const apply=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{if(!enabled.current||dragging||editor.isDestroyed||!editor.isEditable||editor.state.selection.empty)return;if(!editor.isActive('highlight'))editor.commands.setHighlight();});};
  const down=()=>{dragging=true;},up=()=>{dragging=false;apply();};
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){enabled.current=false;setArmed(false);}};
  editor.on('selectionUpdate',apply);editor.view.dom.addEventListener('pointerdown',down);document.addEventListener('pointerup',up);document.addEventListener('keydown',escape);
  return()=>{cancelAnimationFrame(frame);editor.off('selectionUpdate',apply);editor.view.dom.removeEventListener('pointerdown',down);document.removeEventListener('pointerup',up);document.removeEventListener('keydown',escape);};
 },[editor]);
 function toggle(){
  if(!editor||editor.isDestroyed||busy)return;
  if(armed){enabled.current=false;setArmed(false);return;}
  if(!editor.state.selection.empty){editor.chain().focus(undefined,{scrollIntoView:false}).toggleHighlight().run();return;}
  enabled.current=true;setArmed(true);editor.commands.focus(undefined,{scrollIntoView:false});
 }
 return {armed,toggle};
}
