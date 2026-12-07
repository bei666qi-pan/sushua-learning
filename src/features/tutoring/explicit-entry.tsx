'use client';
import {useUiText} from '@/i18n/text';

import React,{useState,type ReactNode} from 'react';
import {TeacherFace} from './teacher-face';

export function ExplicitTutorEntry({children,pending=false,scope,answered=false}:{children:(startOnOpen:boolean)=>ReactNode;pending?:boolean;scope:string;answered?:boolean}){
 const uiText = useUiText();

 // Keep an explicitly opened tutor alive for this browser-tab session only. This
 // survives route/question changes without reviving stale state on a later visit.
 const storageKey=`sushua:tutor-open-session:${scope}`;
 const [openedScope,setOpenedScope]=useState<string|null>(()=>{
  try{return typeof window!=='undefined'&&window.sessionStorage.getItem(storageKey)==='1'?scope:null;}catch{return null;}
 });
 const opened=openedScope===scope;
 function open(){try{window.sessionStorage.setItem(storageKey,'1');}catch{}setOpenedScope(scope);}
 if(opened)return <>{children(true)}</>;
 return <section aria-label={uiText("AI 学习辅导")} className="mt-3"><button type="button" className="study-ai-trigger" disabled={pending} onClick={open}><TeacherFace size={24}/>{answered?uiText("查看 AI 解析"):uiText("获取提示")}</button></section>;
}
