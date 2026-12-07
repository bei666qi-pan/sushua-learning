'use client';
import {useUiText} from '@/i18n/text';


import React,{useState} from 'react';
import {ReadingControlsContext,ReadingActionsContext,SourceReadingAnchorsProvider} from './reading-navigation';
import {ChevronLeft} from 'lucide-react';
import {CourseNavigationLink as Link} from './navigation-link';

type Props = {
 title:string;
 returnHref:string;
 courseTitle:string;
 returnLabel?:string;
 archived?:boolean;
 tabs?:React.ReactNode;
 actions?:React.ReactNode;
 controls?:React.ReactNode;
 status?:React.ReactNode;
 media?:React.ReactNode;
 children:React.ReactNode;
};

/** Sources share their reading frame; only content-specific controls occupy slots. */
export function ContentLearningLayout({title,returnHref,courseTitle,returnLabel,archived,tabs,actions,controls,status,media,children}:Props){
 const uiText = useUiText();

 const [readingTarget,setReadingTarget]=useState<HTMLDivElement|null>(null),[actionTarget,setActionTarget]=useState<HTMLDivElement|null>(null);
 return <ReadingControlsContext.Provider value={readingTarget}><ReadingActionsContext.Provider value={actionTarget}><SourceReadingAnchorsProvider>
  <header className="v2-course-head">
   <div className="course-page-navigation">
    <Link href={returnHref} className="v2-breadcrumb" aria-label={returnLabel??uiText("返回{v0}目录", {v0: String(courseTitle)})} title={courseTitle}><ChevronLeft size={16} aria-hidden="true"/><span>{returnLabel??uiText("课程目录")}</span></Link>
    <h1 title={title}>{title}</h1>
    <div className="course-reading-controls">{controls}<div className="reading-header-slot" ref={setReadingTarget}/></div>
    <div className="course-header-actions">{actions}<div className="reading-header-actions-slot" ref={setActionTarget}/></div>
   </div>
   {archived&&<p className="v2-muted">{uiText("已归档")}</p>}
  </header>
  {tabs&&<div className="course-tabs-row">{tabs}</div>}
  <div className="v2-course-content">
   {status}
   {media}
   {children}
  </div>
 </SourceReadingAnchorsProvider></ReadingActionsContext.Provider></ReadingControlsContext.Provider>;
}
