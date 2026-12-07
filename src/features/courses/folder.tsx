'use client';
import {useUiText} from '@/i18n/text';

import React,{useState} from 'react';
import {CourseHeaderActions} from './header-actions';
import {Archive,ArrowUpRight,BookOpen,CalendarDays,ChevronLeft,Copy,FileQuestion,FileText,Headphones,Plus,Video} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {CourseNavigationLink as Link} from './navigation-link';
import {useClassroomListing} from './classroom-list';
import {LearningAssistantTrigger} from './assistant-trigger';
import {CourseContentRow} from './content-row';
import {courseContentDirectory,sortPinned} from './content-directory';
import {importHref} from '../uploads/import-session';
import {courseRequest} from './client';
import {CourseError,CourseReadRecovery} from './common';
import {timeLabel} from './progressive-model';
import type {CourseDetail} from './model';

type Props={course:CourseDetail;assistantRef?:React.Ref<HTMLButtonElement>;readError?:string;operationError?:string;assistant:boolean;onAssistant:()=>void;onChanged:()=>Promise<void>};

export function CourseFolder({course,assistant,onAssistant,onChanged,readError,operationError,assistantRef}:Props){
 const uiText = useUiText();

 const [showArchived,setShowArchived]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const entries=courseContentDirectory(course,showArchived);
 const classrooms=useClassroomListing({courseId:course.id,archiveFilter:showArchived});
 const rows=sortPinned([...entries.map(entry=>({kind:'source' as const,entry,pinnedAt:entry.source?.lessonPinnedAt})),...classrooms.visible.map(record=>({kind:'classroom' as const,record,pinnedAt:record.lessonPinnedAt}))]);
 const hasPlan=course.artifacts.some(item=>item.kind==='plan');
 const hasPractice=(course.practiceSourceCount??0)>1||course.hasUnscopedPractice===true;
 const hasReview=(course.activeContentCount??0)>=2&&course.reviewAvailable===true;
 async function archiveLesson(id:string,kind:'source'|'classroom',archived:boolean){
  if(saving)return;setSaving(true);setError('');
  try{await courseRequest(course.id,'lesson-archive',{id,kind,archived},undefined,course.learnerId);await onChanged();window.dispatchEvent(new Event('classroom-library-changed'));}
  catch(e){setError((e as Error).message);}finally{setSaving(false);}
 }
 async function pinLesson(id:string,kind:'source'|'classroom',pinned:boolean){
  if(saving)return;setSaving(true);setError('');
  try{await courseRequest(course.id,'lesson-pin',{id,kind,pinned},undefined,course.learnerId);await onChanged();window.dispatchEvent(new Event('classroom-library-changed'));}
  catch(e){setError((e as Error).message);}finally{setSaving(false);}
 }
 return <main className="v2-course-folder">
  <header className="course-folder-header">
   <Link href="/courses" className="v2-breadcrumb"><ChevronLeft size={16} aria-hidden="true"/>{uiText("我的课程")}</Link>
   <h1 title={course.title}>{course.title}</h1>{course.archived&&<span className="course-folder-archived">{uiText("已归档")}</span>}
   <CourseHeaderActions><LearningAssistantTrigger buttonRef={assistantRef} open={assistant} onClick={onAssistant}/></CourseHeaderActions>
  </header>
  <div className="course-folder-body">
   <div className="course-folder-list-heading">
    <h2>{showArchived?uiText("已归档内容"):uiText("学习内容")}</h2>
    <div><Button variant="ghost" aria-pressed={showArchived} onClick={()=>setShowArchived(!showArchived)}><Archive data-icon="inline-start"/>{uiText("已归档")}</Button>
     <Button variant="outline" asChild><Link href={importHref({workspace:course.id,returnTo:`/courses/${course.id}`})}><Plus data-icon="inline-start"/>{uiText("导入资料")}</Link></Button>
    </div>
   </div>
   <CourseError message={error||operationError||''}/><CourseReadRecovery message={readError??''} onRetry={onChanged}/>
   <div className="course-folder-directory">{classrooms.error&&<p role="status">{classrooms.error}<Button variant="ghost" onClick={classrooms.reload}>{uiText("重试")}</Button></p>}<ul className="course-folder-list" aria-label={uiText("课程内容")}>{rows.map(row=>{
    if(row.kind==='classroom'){
     const record=row.record;
     return <CourseContentRow key={`classroom:${record.id}`} title={record.title} href={`/classroom/${record.id}?from=course`} icon={BookOpen} typeLabel={uiText("课堂")} meta={record.durationMs>0?timeLabel(record.durationMs):undefined} status={record.state==='complete'?undefined:{label:record.state==='active'?'待完成同步':record.state==='finishing'?'正在整理':'课堂记录',tone:record.state==='active'||record.state==='finishing'?'pending':'attention'}} actions={{archived:record.lessonArchived,pinned:!!record.lessonPinnedAt,disabled:saving,onArchive:()=>void archiveLesson(record.id,'classroom',!record.lessonArchived),onPin:()=>void pinLesson(record.id,'classroom',!record.lessonPinnedAt)}}/>;
    }
    const entry=row.entry;
    const item=entry.source,lesson=!!item?.sessionId||!!item?.episodeId;
    const Icon=['bilibili','video'].includes(entry.kind)?Video:entry.kind==='file'?Headphones:entry.kind==='note'?BookOpen:FileText;
    return <CourseContentRow key={`source:${entry.id}`} title={entry.title} href={entry.href} icon={Icon} typeLabel={entry.typeLabel} meta={entry.meta} status={entry.status} actions={lesson&&item?{archived:item.lessonArchived,pinned:!!item.lessonPinnedAt,disabled:saving,onArchive:()=>void archiveLesson(item.id,'source',!item.lessonArchived),onPin:()=>void pinLesson(item.id,'source',!item.lessonPinnedAt)}:undefined}/>;
   })}</ul>{classrooms.cursor&&<Button variant="ghost" onClick={()=>void classrooms.loadMore()}>{uiText("更多课堂")}</Button>}
   {!rows.length&&classrooms.loaded&&!classrooms.error&&!classrooms.cursor&&!readError&&<div className="course-folder-empty">{showArchived?uiText("暂无已归档内容"):uiText("暂无内容")}</div>}</div>
   {!showArchived&&(hasPractice||hasReview||hasPlan)&&<nav className="course-folder-overview" aria-label={uiText("全课程学习")}>
    {hasPractice&&<Link href={`/courses/${course.id}?tab=practice`}><span className="course-overview-icon"><FileQuestion size={19} aria-hidden="true"/></span><span><strong>{uiText("综合练习")}</strong><small>{course.readyCount} {uiText("道题")}</small></span><ArrowUpRight size={17} aria-hidden="true"/></Link>}
    {hasReview&&<Link href={`/courses/${course.id}?tab=cards`}><span className="course-overview-icon"><Copy size={19} aria-hidden="true"/></span><span><strong>{uiText("全课程复习")}</strong>{(course.reviewDueCount??0)>0&&<small>{course.reviewDueCount} {uiText("张待复习")}</small>}</span><ArrowUpRight size={17} aria-hidden="true"/></Link>}
    {hasPlan&&<Link href={`/courses/${course.id}?tab=plan`}><span className="course-overview-icon"><CalendarDays size={19} aria-hidden="true"/></span><span><strong>{uiText("学习安排")}</strong></span><ArrowUpRight size={17} aria-hidden="true"/></Link>}
   </nav>}
  </div>
 </main>;
}
