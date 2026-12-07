'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {runNoteNavigation} from './note-edit-navigation';

export const courseStudyViews=[['notes','笔记'],['materials','原文'],['practice','练习'],['cards','复习']] as const;
export type CourseStudyView=typeof courseStudyViews[number][0];

export function CourseStudyTabs({value,onChange,notesOnly=false}:{value:string;onChange:(view:CourseStudyView)=>void;notesOnly?:boolean}){
 const uiText = useUiText();

 return <nav className="v2-course-tabs" aria-label={uiText("内容学习方式")}>{courseStudyViews.filter(([view])=>!notesOnly||view==='notes').map(([view,label])=><button key={view} aria-current={value===view?'page':undefined} onClick={()=>void runNoteNavigation(()=>onChange(view))}>{uiText(label)}</button>)}</nav>;
}
