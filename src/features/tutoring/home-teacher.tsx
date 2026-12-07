'use client';
import {useUiText} from '@/i18n/text';

import React,{lazy,Suspense,useEffect,useRef,useState} from 'react';
import {TeacherFace} from './teacher-face';
const TeacherChat=lazy(()=>import('./teacher-chat').then(module=>({default:module.TeacherChat})));
export function HomeTeacher({variant='default',visible=true}:{variant?:'default'|'waiting';visible?:boolean}){
 const uiText = useUiText();

 const [loaded,setLoaded]=useState(false),[open,setOpen]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(open&&!dialog.current?.open)dialog.current?.showModal();},[open]);
 return <>
  {variant==='waiting'?<p className="processing-chat-invitation" hidden={!visible}><TeacherFace size={22}/><span>{uiText("等待的时候～可以找")}<button ref={trigger} type="button" className="processing-chat-link" aria-haspopup="dialog" aria-expanded={open} onClick={()=>{window.dispatchEvent(new window.CustomEvent('sushua:overlay-open'));setLoaded(true);setOpen(true);}}>{uiText("小团子聊天")}</button>{uiText("哦")}</span></p>:<button ref={trigger} type="button" className="home-teacher-entry" aria-haspopup="dialog" aria-expanded={open} onClick={()=>{window.dispatchEvent(new window.CustomEvent('sushua:overlay-open'));setLoaded(true);setOpen(true);}}><TeacherFace size={24}/>{uiText("问问小团子")}</button>}
  <dialog ref={dialog} className="home-teacher-dialog" aria-label={uiText("小团子老师")} onClose={()=>{setOpen(false);trigger.current?.focus();}}>
   <button type="button" className="home-teacher-close" aria-label={uiText("关闭对话")} onClick={()=>dialog.current?.close()}>{uiText("关闭")}<span aria-hidden="true">×</span></button>
   {loaded&&<Suspense fallback={<p role="status" className="home-teacher-loading">{uiText("正在打开对话…")}</p>}><TeacherChat home active={open}/></Suspense>}
  </dialog>
 </>;
}
