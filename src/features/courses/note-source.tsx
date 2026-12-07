'use client';
import {useUiText} from '@/i18n/text';

import React,{useState} from 'react';
import type {CourseSource} from './model';

/** The published quotation remains readable while the optional original viewer loads. */
export function NoteSource({source,children}:{source:CourseSource;children:React.ReactNode}){
 const uiText = useUiText();

 const [expanded,setExpanded]=useState(false);
 return <div className="note-source"><blockquote aria-label={uiText("引用片段")}>{source.text}</blockquote><details open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}><summary>{uiText("查看完整原文")}</summary>{expanded&&children}</details></div>;
}
