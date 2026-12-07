'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useContext,useEffect,useRef} from 'react';
import dynamic from 'next/dynamic';
import {LocalizedLoading} from '@/i18n/loading-text';
import {CourseQuestionAssistantContext} from '@/features/courses/header-actions';
const TutorPanel=dynamic(()=>import('./panel').then(module=>module.TutorPanel),{loading:()=> <LocalizedLoading text="正在打开助手…"/>});
export function QuestionAssistant(props:React.ComponentProps<typeof TutorPanel>&{workspaceId:string}){
 const uiText = useUiText();
 const target=useRef<HTMLDivElement>(null);
 const header=useContext(CourseQuestionAssistantContext),onChange=header?.onChange;
 const focus=useCallback(()=>{target.current?.scrollIntoView({block:'center',behavior:'smooth'});target.current?.focus({preventScroll:true});},[]);
 useEffect(()=>{onChange?.({open:false,onClick:focus,inline:true});return()=>onChange?.(null);},[onChange,focus]);
 return <div ref={target} className="question-assistant-inline" tabIndex={-1} aria-label={uiText('AI 学习辅导')}><TutorPanel {...props}/></div>;
}
