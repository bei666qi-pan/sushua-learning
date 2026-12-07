'use client';
import {useUiText} from '@/i18n/text';

import React,{useState} from 'react';
import Link from 'next/link';
import {ArrowRight,ArrowUpRight,BookOpen,MoreHorizontal,FileText,Plus,Video} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {CourseError} from './common';
import {requestCourseJob,courseRequest} from './client';
import {materialDurationLabel,materialNotesHref,materialStatusLabels} from './materials-model';
import {importHref} from '../uploads/import-session';
import {EnergyRecoveryLink} from '@/features/energy/client';
import {energyFailureCode} from '@/features/energy/model';
import type {CourseMaterial} from './model';

export function CourseMaterials({courseId,items,onSource,onChanged,embedded=false}:{embedded?:boolean;courseId:string;items:CourseMaterial[];onSource:(versionId:string)=>void;onChanged:()=>Promise<void>}){
 const uiText = useUiText();

 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[errorCode,setErrorCode]=useState('');
 async function control(item:CourseMaterial,action:'retry'|'resume'|'cancel'){
  if(busy)return;setBusy(item.id);setError('');setErrorCode('');
  try{
   if(item.episodeId)await courseRequest(courseId,'link-imports',{action,episodeId:item.episodeId});
   else if(item.sessionId)await courseRequest(courseId,`sessions/${item.sessionId}`,{action:action==='resume'?'retry':action});
   await onChanged();
  }catch(e){setError((e as Error).message);setErrorCode((e as {code?:string}).code??'');}
  finally{setBusy('');}
 }
 async function summarize(item:CourseMaterial){if(busy||!item.documentVersionId)return;setBusy(item.id);setError('');setErrorCode('');try{if(item.noteJobId)await courseRequest(courseId,'jobs',{action:'retry',id:item.noteJobId});else await requestCourseJob(courseId,'note',{documentVersionId:item.documentVersionId});await onChanged();}catch(e){setError((e as Error).message);setErrorCode((e as {code?:string}).code??'');}finally{setBusy('');}}
 return <section className="v2-panel course-materials" aria-label={embedded?uiText("内容状态"):uiText("课程资料")}>
  {!embedded&&<div className="course-materials-head"><div><h2>{uiText("课程资料")}</h2>{items.length>0&&<span>{items.length} {uiText("份资料")}</span>}</div><Button variant="outline" asChild><Link href={importHref({workspace:courseId,returnTo:`/courses/${courseId}?tab=materials`})}><Plus data-icon="inline-start"/>{uiText("导入资料")}</Link></Button></div>}
  <CourseError message={uiText.error(error)} code={errorCode}/>
  {items.length?<ul className="course-materials-list">{items.map(item=>{
   const href=materialNotesHref(courseId,item),isCourse=!!item.sessionId||!!item.episodeId;
   const recoverable=['failed','partial','cancelled'].includes(item.status),active=isCourse&&!recoverable&&!['complete','completed'].includes(item.status);
   const recoveryHref=!isCourse&&recoverable&&!href&&item.documentVersionId?`/learn/${courseId}?document=${item.documentVersionId}`:null;
   const canControl=!!item.episodeId||!!item.sessionId&&['failed','partial'].includes(item.status);
   const Icon=isCourse?['bilibili','video'].includes(item.kind)?Video:BookOpen:FileText;
   const status=recoverable?(href?null:materialStatusLabels[item.status]??'整理未完成'):['queued','running'].includes(item.noteState??'')?'正在整理笔记':href&&(['complete','completed'].includes(item.status)||item.noteState==='complete')?null:href&&!recoverable?'笔记持续更新':materialStatusLabels[item.status]??'等待处理';
   const content=<><span className="course-material-icon"><Icon size={20} aria-hidden="true"/></span><div className="course-material-copy">{!embedded&&<h3>{item.title}</h3>}<p>{item.durationMs>0&&<span>{uiText("时长")}{materialDurationLabel(item.durationMs)}</span>}{status&&<span data-attention={recoverable||undefined}>{status}</span>}</p></div>{href&&!embedded&&<span className="course-material-read">{uiText("阅读笔记")}<ArrowRight size={15} aria-hidden="true"/></span>}</>;
   return <li key={item.id} className="course-material-item">
    {href?<Link className="course-material-main is-readable" href={href} aria-label={uiText("阅读{v0}的笔记", {v0: String(item.title)})}>{content}</Link>:<div className="course-material-main">{content}</div>}
    {(item.sourceUrl||item.documentVersionId||recoverable&&canControl||active&&canControl)&&<div className="course-material-actions">
     {!isCourse&&!href&&item.documentVersionId&&item.status==='ready'&&item.noteCanRetry!==false&&!['queued','running','complete','cancelled'].includes(item.noteState??'')&&<Button className="course-material-summarize" variant="outline" disabled={!!busy} onClick={()=>void summarize(item)}>{busy===item.id?uiText("正在提交…"):item.noteState==='failed'?uiText("继续整理笔记"):uiText("生成总结笔记")}</Button>}
     {recoveryHref&&<Button variant="outline" asChild><Link href={recoveryHref}>{uiText("继续整理")}</Link></Button>}
     {!href&&!isCourse&&!recoverable&&item.documentVersionId&&<Button className="course-material-original" variant="ghost" onClick={()=>onSource(item.documentVersionId!)}>{uiText("查看原文")}</Button>}
     {item.sourceUrl&&<a className="course-material-source" href={item.sourceUrl} target="_blank" rel="noreferrer">{['bilibili','video'].includes(item.kind)?uiText("查看原视频"):uiText("查看来源")}<ArrowUpRight size={14} aria-hidden="true"/></a>}
     {recoverable&&canControl&&<Button variant="ghost" disabled={!!busy} onClick={()=>void control(item,item.status==='cancelled'?'resume':'retry')}>{busy===item.id?uiText("正在处理…"):uiText("继续整理")}</Button>}
     {(item.documentVersionId||canControl&&active)&&<ActionMenu trigger={<Button className="course-material-more" variant="ghost" size="icon" aria-label={uiText("{v0}的更多操作", {v0: String(item.title)})}><MoreHorizontal/></Button>}>
      {item.documentVersionId&&<>{(!!href||isCourse||recoverable)&&<ActionMenuItem onSelect={()=>onSource(item.documentVersionId!)}>{uiText("查看原文")}</ActionMenuItem>}<ActionMenuItem asChild><Link href={`/courses/${courseId}?tab=cards&mode=audio&document=${item.documentVersionId}`}>{uiText("听重点")}</Link></ActionMenuItem><ActionMenuItem asChild><Link href={`/learn/${courseId}?document=${item.documentVersionId}`}>{uiText("处理详情")}</Link></ActionMenuItem></>}
      {active&&canControl&&<ActionMenuItem disabled={!!busy} onSelect={()=>void control(item,'cancel')}>{busy===item.id?uiText("正在处理…"):uiText("暂停整理")}</ActionMenuItem>}
     </ActionMenu>}
    </div>}
    {item.error&&recoverable&&energyFailureCode(item.error)&&<EnergyRecoveryLink code={energyFailureCode(item.error)}/>}
   </li>;
  })}</ul>:<div className="v2-empty"><FileText/><h3>{uiText("还没有资料")}</h3><p>{uiText("导入课件、录音或课程链接。")}</p></div>}
 </section>;
}
