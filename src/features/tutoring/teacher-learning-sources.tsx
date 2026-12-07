'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {ArrowUpRight,BookOpen,ChevronDown,FileText} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NavigationLink} from '@/components/study/navigation-link';
import {teacherLearningUnits,teacherNoteHref,teacherPracticeHref,type TeacherSource} from './teacher-sources';

export function TeacherLearningSources({sources,onSource}:{sources:TeacherSource[];onSource:(source:TeacherSource)=>void}){
 const uiText = useUiText();

 return <div className="teacher-learning-resources">
  <div className="teacher-learning-units" aria-label={uiText("相关小节")}>{teacherLearningUnits(sources).map(source=><div className="teacher-learning-unit" key={source.learningUnit!.noteId}>
   <span className="teacher-learning-icon" aria-hidden="true"><BookOpen/></span>
   <strong className="teacher-learning-title">{source.learningUnit!.title}</strong><div className="teacher-learning-actions">
    <Button asChild><NavigationLink href={teacherNoteHref(source)}>{uiText("阅读笔记")}<ArrowUpRight data-icon="inline-end" aria-hidden="true"/></NavigationLink></Button>
    {source.learningUnit!.hasPractice&&<Button variant="outline" asChild><NavigationLink href={teacherPracticeHref(source)}>{uiText("练习")}</NavigationLink></Button>}
   </div>
  </div>)}</div>
  <details className="teacher-source-details"><summary><FileText aria-hidden="true"/><span>{uiText("查看来源")}</span><ChevronDown className="teacher-source-chevron" aria-hidden="true"/></summary><div className="teacher-source-chips" aria-label={uiText("回答来源")}>{sources.map(source=><button type="button" key={source.citation} onClick={()=>onSource(source)}><FileText size={13} aria-hidden="true"/>{source.citation}. {source.learningUnit?.title??source.title}</button>)}</div></details>
 </div>;
}
