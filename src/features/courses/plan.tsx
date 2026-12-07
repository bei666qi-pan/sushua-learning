'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {NoteDocument} from './note-document';
import {useSearchParams} from 'next/navigation';
import dynamic from 'next/dynamic';
import {ArrowRight,ArrowLeft,Check,ChevronDown} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Field,FieldGroup,FieldLabel} from '@/components/ui/field';
import {CourseError,CourseLoading} from './common';
import {courseRequest} from './client';
import {dateKey,type NoteNode,type CourseArtifact,type StudyTask} from './model';
import {taskHref,canManuallyComplete,type DailyArrangement} from './study-plan';
import {reportCourseLearning} from '@/features/operations/client';
const PracticePanel=dynamic(()=>import('@/features/quiz/practice-panel').then(m=>m.PracticePanel));
const ReviewPanel=dynamic(()=>import('@/features/flashcards/review-panel').then(m=>m.ReviewPanel));
const CourseReading=dynamic(()=>import('./reading').then(m=>m.CourseReading));
const RetestPanel=dynamic(()=>import('./retest-panel').then(m=>m.RetestPanel));
type View={plan:CourseArtifact|null;preview:DailyArrangement|null};
export function CoursePlan({courseId,learnerId,plan:parentPlan,onSaved,notes=[],retestsEnabled=false}:{courseId:string;learnerId:string;plan?:CourseArtifact;onSaved:()=>void;notes?:CourseArtifact[];retestsEnabled?:boolean}){
 const uiText = useUiText();

 const params=useSearchParams(),taskId=params.get('task');
 const [view,setView]=useState<View>(),[preview,setPreview]=useState<DailyArrangement|null>(null),[exam,setExam]=useState(''),[minutes,setMinutes]=useState(30),[settings,setSettings]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{const result=await courseRequest<View>(courseId,'plan');setView(result);setError('');}catch(e){setError((e as Error).message);}},[courseId]);
 useEffect(()=>{void load();},[load,parentPlan?.version]);
 useEffect(()=>{if(!taskId)return;const timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},4000);return()=>clearInterval(timer);},[load,taskId]);
 const plan=view?.plan,body=(plan?.body??view?.preview) as DailyArrangement|undefined,tasks=body?.tasks??[];
 const task=tasks.find(t=>t.id===taskId);
 useEffect(()=>{if(!task?.completed)return;const key=`sushua.task-complete.v1:${learnerId}:${courseId}:${task.id}`;try{if(localStorage.getItem(key))return;reportCourseLearning('study_task_completed','completed');localStorage.setItem(key,'1');}catch{}},[task?.id,task?.completed,learnerId,courseId]);
 const mutate=useCallback(async(action:string,id?:string)=>{setBusy(true);setError('');try{const result=await courseRequest<CourseArtifact>(courseId,'plan',{action,version:plan?.version,taskId:id,...(['preview','arrange'].includes(action)?{examDate:exam,dailyMinutes:minutes}:{})});if(action==='start')reportCourseLearning('study_task_started','started');setView({plan:result,preview:null});setPreview(null);setSettings(false);onSaved();}catch(e){setError((e as Error).message);}finally{setBusy(false);}},[courseId,plan?.version,exam,minutes,onSaved]);
 useEffect(()=>{if(!task||task.startedAt||task.completed||task.unavailable)return;void mutate('start',task.id);
 // Starting is idempotent on the server; a failed request is retried explicitly.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[task?.id]);
 async function previewSettings(){setBusy(true);setError('');try{const r=await courseRequest<View>(courseId,'plan',{action:'preview',examDate:exam,dailyMinutes:minutes});setPreview(r.preview);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 const next=tasks.find(t=>!t.completed&&!t.unavailable&&t.date<=dateKey());
 const row=(t:StudyTask)=><article className="v2-arrangement-row" data-next={t.id===next?.id||undefined} key={t.id}><span className="v2-task-kind" aria-hidden="true">{t.completed?<Check/>:t.kind==='review'?uiText("记"):t.kind==='practice'?uiText("练"):uiText("读")}</span><div><strong>{t.title}</strong><p>{t.reason??uiText("旧版任务，请重新安排以关联具体内容")} {uiText("· 约")}{t.minutes} {uiText("分钟")}</p><small>{t.unavailable?uiText("内容已更新或不可用，请重新安排"):t.completed?uiText("已完成"):t.startedAt?uiText("已开始，可继续学习"):t.date||uiText("尚未安排日期")}</small></div>{!t.completed&&!!t.date&&plan&&!preview&&<Button asChild variant={t.id===next?.id?'default':'outline'} disabled={t.unavailable}><Link aria-disabled={t.unavailable} href={t.unavailable?`/courses/${courseId}?tab=plan`:taskHref(courseId,t)}>{t.startedAt?uiText("继续"):uiText("开始")}<ArrowRight data-icon="inline-end"/></Link></Button>}</article>;
 if(!view)return <section className="v2-panel"><CourseError message={uiText.error(error)}/>{error?<Button onClick={()=>void load()}>{uiText("重新加载")}</Button>:<CourseLoading/>}</section>;
 if(taskId)return <section className="v2-panel v2-study-task"><Link className="review-back" href={`/courses/${courseId}?tab=plan`}><ArrowLeft aria-hidden="true"/>{uiText("返回安排")}</Link><CourseError message={uiText.error(error)}/>{!task?<p>{uiText("这项任务已不在当前安排中，请返回查看最新安排。")}</p>:<><header className="v2-task-banner"><span>{task.target?.kind==='retest'?uiText("次日再测"):task.kind==='review'?uiText("闪卡复习"):task.kind==='practice'?uiText("错题巩固"):uiText("阅读时间")}</span><h2>{task.title}</h2><p>{task.completed?uiText("本次任务已完成"):uiText("进度 {v0} / {v1}", {v0: String(task.progress??0),v1: String(task.targetCount??1)})} {uiText("· 约")}{task.minutes} {uiText("分钟")}</p></header>{task.unavailable?<p>{uiText("内容已更新或不可用，请返回重新安排。")}</p>:task.completed?<div className="v2-task-finished"><Check/><h3>{uiText("这一项完成了")}</h3><Button asChild><Link href={next?taskHref(courseId,next):`/courses/${courseId}?tab=plan`}>{next?uiText("继续下一项"):uiText("查看学习安排")}</Link></Button></div>:!task.startedAt?<Button disabled={busy} onClick={()=>void mutate('start',task.id)}>{busy?uiText("正在准备…"):uiText("开始这项任务")}</Button>:<>{task.target?.kind==='retest'&&<RetestPanel key={task.id} courseId={courseId} enabled={retestsEnabled} initialRetestId={task.target.id}/>}{task.target?.kind==='question'&&<PracticePanel key={task.id} workspaceId={courseId} expectedLearnerId={learnerId} taskSessionKey={task.id} questionVersionId={task.target.id} embedded tutoringEnabled onCompletedChange={completed=>{if(completed)void load();}}/>}{task.target?.kind==='card'&&<ReviewPanel workspaceId={courseId} flashcardId={task.target.id} embedded onSaved={()=>void load()}/>} {task.target?.kind==='document'&&<CourseReading courseId={courseId} learnerId={learnerId} documentVersionId={task.target.id}/>} {task.target?.kind==='note'&&<NoteDocument content={(notes.find(n=>n.id===task.target?.id)?.body.content??{type:'doc'}) as NoteNode} presentation={notes.find(n=>n.id===task.target?.id)?.body.presentation} sources={(notes.find(n=>n.id===task.target?.id)?.body.sources??[]) as import('./model').CourseSource[]}/>}{!task.target&&<p>{uiText("这是旧版任务，无法确定对应资料。你可以手动完成，或返回重新安排。")}</p>}{canManuallyComplete(task)&&<footer className="v2-reading-finish"><Button disabled={busy} onClick={()=>void mutate('complete',task.id)}>{busy?uiText("正在保存…"):task.target?uiText("本次阅读完成"):uiText("标记旧任务完成")}</Button></footer>}</>}</>}</section>;
 const displayed=preview??body??{tasks:[],backlog:[]};
 return <section className="v2-arrangements review-arrangements"><Link className="review-back" href={`/courses/${courseId}?tab=cards`}><ArrowLeft aria-hidden="true"/>{uiText("返回复习")}</Link><header className="review-feature-heading"><h2>{uiText("学习安排")}</h2>{plan&&<Button variant="outline" onClick={()=>{setExam(String(plan.body.examDate??''));setMinutes(Number(plan.body.dailyMinutes??30));setSettings(!settings);setPreview(null);}}>{uiText("调整安排")}</Button>}</header><CourseError message={uiText.error(error)}/>{!!body?.examDate&&body.examDate<dateKey()&&<p role="status">{uiText("原考试日期已过，请调整日期或改为未来 7 天安排。")}</p>}
 {(settings||!plan)&&<section className="v2-arrangement-settings" aria-label={uiText("安排设置")}><FieldGroup><Field><FieldLabel htmlFor="daily-minutes">{uiText("每天可用时间")}</FieldLabel><Select value={String(minutes)} onValueChange={value=>{setMinutes(Number(value));setPreview(null);}}><SelectTrigger id="daily-minutes"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{[15,30,45,60,90,120,180,240].map(value=><SelectItem key={value} value={String(value)}>{value} {uiText("分钟")}</SelectItem>)}</SelectGroup></SelectContent></Select></Field><Field><FieldLabel htmlFor="exam-date">{uiText("考试日期（选填）")}</FieldLabel><Input id="exam-date" type="date" min={dateKey()} value={exam} onChange={e=>{setExam(e.target.value);setPreview(null);}}/></Field></FieldGroup><p className="v2-muted">{uiText("未填考试日期时安排未来 7 天。")}</p><div className="v2-actions"><Button variant="outline" disabled={busy} onClick={()=>void previewSettings()}>{uiText("预览安排")}</Button>{(preview||!plan&&minutes===30&&!exam)&&displayed.tasks.length>0&&<Button disabled={busy} onClick={()=>void mutate('arrange')}>{busy?uiText("正在保存…"):plan?uiText("采用新安排"):uiText("采用安排")}</Button>}{plan&&<Button variant="ghost" onClick={()=>{setSettings(false);setPreview(null);}}>{uiText("取消")}</Button>}</div></section>}
 {preview&&<p role="status">{uiText("以下是预览，采用后才会保存。")}</p>}
 {([['今天',displayed.tasks.filter(t=>!t.completed&&t.date===dateKey())],['待补学',displayed.tasks.filter(t=>!t.completed&&t.date<dateKey())],['接下来',displayed.tasks.filter(t=>!t.completed&&t.date>dateKey())],['已完成',displayed.tasks.filter(t=>t.completed)]] as [string,StudyTask[]][]).map(([label,rows])=>{
  if(!rows.length)return null;
  if(label==='接下来'||label==='已完成')return <details className="v2-arrangement-group" key={label}><summary>{uiText(label)}<small>{rows.length} {uiText("项")}</small><ChevronDown aria-hidden="true"/></summary>{rows.map(row)}</details>;
  return <section className="v2-arrangement-group" key={label}><h3>{uiText(label)}<small>{rows.length} {uiText("项")}</small></h3>{label==='待补学'&&plan&&!preview&&<Button variant="ghost" onClick={()=>{setSettings(true);setMinutes(Number(plan.body.dailyMinutes??30));setExam(String(plan.body.examDate??'')>=dateKey()?String(plan.body.examDate):'');setPreview(null);}}>{uiText("顺延未完成安排")}</Button>}{rows.map(row)}</section>;
 })}
 {displayed.backlog?.length>0&&<details className="v2-arrangement-group"><summary>{uiText("待安排 ·")}{displayed.backlog.length} {uiText("项超出可用时间")}</summary><p>{uiText("增加每日时间或延后考试日期，再预览安排。")}</p>{displayed.backlog.map(row)}</details>}
 {!displayed.tasks.length&&!displayed.backlog?.length&&<div className="v2-empty"><p>{uiText("暂无待安排内容。")}</p><Button asChild variant="outline"><Link href={`/courses/${courseId}?tab=materials`}>{uiText("查看课程资料")}</Link></Button></div>}
 </section>;
}
