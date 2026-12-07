'use client';
import {useUiText} from '@/i18n/text';

import {ClassroomRecoveryButton} from './classroom-recovery-button';
import {useContinuity} from '@/features/continuity/use-continuity';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {CourseLoading,CourseReadRecovery,CourseError} from './common';
import {ClassroomSavedMaterials} from './classroom-materials';
import {ClassroomLiveNotes} from './classroom-live-notes';
import {LearningAssistantListener,openLearningAssistant} from './learning-assistant';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {AlertCircle,ChevronDown,FolderInput,Play} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ReadingAudioPlayer,ReadingAudioToggle} from '@/components/ui/reading-audio-player';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {CourseHeaderActions,CourseQuestionAssistantContext,type CourseQuestionAssistantControl} from './header-actions';
import {LearningAssistantTrigger} from './assistant-trigger';
import {ContentLearningLayout} from './content-learning-layout';
import {LoadingState} from '@/components/ui/loading-state';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectGroup,SelectItem} from '@/components/ui/select';
import {classroomCache} from './classroom-cache';
import {classroomRequest,createClassroomSync} from './classroom-client';
import type {ClassroomRecord} from './classroom-model';
import {courseRequest} from './client';
import type {CourseSummary} from './library';
import {RetainedCourseView} from './retained-view';
import {CourseSessionPanel} from './session-panel';
import dynamic from 'next/dynamic';
const ContentReviewWorkspace=dynamic(()=>import('./content-review').then(x=>x.ContentReviewWorkspace),{loading:()=> <LoadingState label="正在读取复习内容…"/>});
import {CourseStudyTabs,courseStudyViews,type CourseStudyView} from './study-tabs';
import {RetestPanel} from './retest-panel';
import {timeLabel} from './progressive-model';
import {CLASSROOM_PLAYBACK_EVENT,requestClassroomPlayback,type ClassroomPlaybackRequest} from './classroom-events';

export {ClassroomList} from './classroom-list';

export function ClassroomRecordPage({id,notebookEnabled,classChecksEnabled,retestsEnabled}:{id:string;notebookEnabled:boolean;classChecksEnabled:boolean;retestsEnabled:boolean}){
 const uiText = useUiText();

 const params=useSearchParams();
 const requestedView=params.get('view'),studyView:CourseStudyView=courseStudyViews.some(([view])=>view===requestedView)?requestedView as CourseStudyView:params.get('retest')?'practice':'notes';
 function setStudyView(view:CourseStudyView){const url=new URL(location.href);url.searchParams.set('view',view);if(view==='cards')url.searchParams.delete('section');history.replaceState(null,'',url);}
 const [sectionHeaderTarget,setSectionHeaderTarget]=useState<HTMLDivElement|null>(null),[reviewHeaderTarget,setReviewHeaderTarget]=useState<HTMLDivElement|null>(null);
 const [assistant,setAssistant]=useState(false),[reviewOpen,setReviewOpen]=useState(false),[assignmentOpen,setAssignmentOpen]=useState(false);
 const [questionAssistant,setQuestionAssistant]=useState<CourseQuestionAssistantControl|null>(null);
 useEffect(()=>{if(questionAssistant)setAssistant(false);},[questionAssistant]);
 const assistantTrigger=useRef<HTMLButtonElement>(null),assignmentTrigger=useRef<HTMLButtonElement>(null);
 const [loadedRecord,setRecord]=useState<ClassroomRecord>(),[courses,setCourses]=useState<CourseSummary[]>([]),[error,setError]=useState(''),[saving,setSaving]=useState(false),[organizing,setOrganizing]=useState(false);
 const record=loadedRecord?.id===id?loadedRecord:undefined;
 const read=useCallback((signal:AbortSignal)=>classroomRequest<ClassroomRecord>(id,undefined,undefined,signal),[id]);
 const {error:readError,reload:load,refresh}=useResumableRead(read,setRecord);
 useEffect(()=>{const refresh=()=>void load();window.addEventListener('classroom-record-updated',refresh);void courseRequest<{items:CourseSummary[]}>('').then(r=>setCourses(r.items.filter(c=>!c.archived))).catch(()=>{});return()=>window.removeEventListener('classroom-record-updated',refresh);},[load]);
 // Upload recovery is local and quiet; read already-published notes while it runs.
 const uploadOwner=record?.learnerId,uploadPending=record?.uploadComplete===false,recordState=record?.state;
 useEffect(()=>{
  if(!uploadOwner||!uploadPending&&recordState!=='active')return;let stopped=false,busy=false,delay=3000,timer:ReturnType<typeof setTimeout>|undefined;
  const resume=async()=>{if(stopped||busy)return;busy=true;try{
   const draft=(await classroomCache.list(uploadOwner)).find(d=>d.id===id&&d.stopped&&!d.interrupted);if(!draft)return;
   const result=await createClassroomSync(draft,()=>{}).finish();if(stopped)return;
   if(result.uploadComplete!==false){setRecord(result);window.dispatchEvent(new Event('classroom-record-updated'));return;}
  }catch(error){const failure=error as {code?:string;status?:number};if(['learner_changed','account_banned','authentication_required','not_found','idempotency_conflict','invalid_request'].includes(failure.code??'')||[401,403,404].includes(failure.status??0))return;/* Keep transient upload failures local while the saved content remains readable. */}
  finally{busy=false;}
  if(!stopped){timer=setTimeout(()=>void resume(),delay);delay=Math.min(30000,delay*2);}};
  const online=()=>{clearTimeout(timer);void resume();};window.addEventListener('online',online);void resume();
  return()=>{stopped=true;clearTimeout(timer);window.removeEventListener('online',online);};
 },[id,uploadOwner,uploadPending,recordState]);
 useEffect(()=>{if(!recordState||!uploadPending&&!['active','finishing'].includes(recordState))return;const timer=setInterval(()=>void refresh(),3000);return()=>clearInterval(timer);},[recordState,uploadPending,refresh]);
 async function organize(){
  if(!record||organizing)return;
  setOrganizing(true);setError('');
  try{setRecord(await classroomRequest<ClassroomRecord>(id+'/organize',{},record.learnerId));window.dispatchEvent(new Event('classroom-record-updated'));}
  catch(error){setError((error as Error).message);}
  finally{setOrganizing(false);}
 }
 async function assign(courseId:string){if(!record||saving)return;setSaving(true);setError('');try{setRecord(await classroomRequest<ClassroomRecord>(id+'/assignment',{courseId:courseId||null},record.learnerId));setAssignmentOpen(false);window.dispatchEvent(new Event('study-library-changed'));window.dispatchEvent(new Event('classroom-library-changed'));}catch(e){setError((e as Error).message);}finally{setSaving(false);}}
 return <main className="v2-course-page classroom-record-page"><LearningAssistantListener open={assistant} onOpenChange={setAssistant} learnerId={record?.learnerId}/><CourseHeaderActions><LearningAssistantTrigger buttonRef={assistantTrigger} open={questionAssistant?.open??assistant} inline={questionAssistant?.inline} onClick={questionAssistant?.onClick??(()=>{if(assistant)setAssistant(false);else if(record)openLearningAssistant({scope:{workspaceId:record.workspaceId,context:{kind:'classroom',classroomId:record.id},label:'本节课堂'},returnFocus:assistantTrigger.current??undefined});})}/></CourseHeaderActions>
 <Dialog open={assignmentOpen} onOpenChange={setAssignmentOpen}><DialogContent className="classroom-assignment-dialog" onCloseAutoFocus={event=>{event.preventDefault();assignmentTrigger.current?.focus();}}><DialogHeader><DialogTitle>{uiText("归入课程")}</DialogTitle><DialogDescription className="sr-only">{uiText("更改课堂所属课程，已保存的学习内容保持关联。")}</DialogDescription></DialogHeader><div className="classroom-assignment"><label className="sr-only" htmlFor="classroom-course">{uiText("归入课程")}</label><Select value={record?.courseId??'unassigned'} disabled={!record||saving} onValueChange={value=>void assign(value==='unassigned'?'':value)}><SelectTrigger id="classroom-course" aria-label={uiText("归入课程")} aria-busy={saving}><SelectValue/></SelectTrigger><SelectContent><SelectGroup><SelectItem value="unassigned">{uiText("未归类课堂")}</SelectItem>{record?.courseId&&!courses.some(c=>c.id===record.courseId)&&<SelectItem value={record.courseId}>{record.courseTitle}</SelectItem>}{courses.map(c=><SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}</SelectGroup></SelectContent></Select>{saving&&<LoadingState label={uiText("正在保存归类…")}/>}</div></DialogContent></Dialog>
 {!record&&<ContentLearningLayout title={uiText("课堂笔记")} returnHref="/courses" courseTitle={uiText("我的课程")} returnLabel={uiText("我的课程")}><CourseError message={uiText.error(error)}/><CourseReadRecovery message={readError} onRetry={load} fallback={<CourseLoading label={uiText("正在打开课堂…")}/>}/></ContentLearningLayout>}
 {record&&<ClassroomRecordingTools key={`tools:${record.id}`} title={record.title} record={record} playbackActive={studyView==='notes'||studyView==='materials'} backToCourse={params.get('from')==='course'} fromLibrary={params.get('from')==='library'} management={<Button variant="ghost" size="icon" ref={assignmentTrigger} aria-label={uiText("归入课程")} disabled={saving} onClick={()=>setAssignmentOpen(true)}><FolderInput/></Button>}>{({actions,media,returnHref,returnLabel})=><ContentLearningLayout title={record.title} returnHref={returnHref} returnLabel={returnLabel} courseTitle={record.courseTitle??returnLabel} actions={actions} controls={<><div className="course-section-header" hidden={studyView==='cards'} ref={setSectionHeaderTarget}/><div className="course-section-header" hidden={studyView!=='cards'} ref={setReviewHeaderTarget}/></>} tabs={<CourseStudyTabs value={studyView} onChange={setStudyView}/>} status={<><CourseError message={uiText.error(error)}/><CourseReadRecovery message={readError} onRetry={load}/></>} media={media}>
  {record.canOrganize&&studyView==='notes'&&<Button disabled={organizing} onClick={()=>void organize()}>{uiText(organizing?"正在准备…":"整理笔记")}</Button>}
  {record.canRecover&&<ClassroomRecoveryButton sessionId={record.id} learnerId={record.learnerId} onRecovered={load}/>}
  {record.state==='active'&&<Link className="v2-text-link" href={`/classroom?recover=${record.id}`}>{uiText("继续上课")}</Link>}


  <CourseQuestionAssistantContext.Provider value={{onChange:setQuestionAssistant,triggerRef:assistantTrigger}}>{studyView==='cards'&&<ContentReviewWorkspace onPractice={()=>setStudyView('practice')} controlsTarget={reviewHeaderTarget} key={`review:${record.courseId??record.workspaceId}:${record.id}:${params.get('section')??''}`} scope={{courseId:record.courseId??record.workspaceId,contentId:record.id,...(params.get('section')?{sectionId:params.get('section')!}:{})}} learnerId={record.learnerId}/>}<RetainedCourseView key={`reader:${record.workspaceId}:${record.learnerId}:${record.id}`} active={studyView!=='cards'}><CourseSessionPanel sectionTarget={sectionHeaderTarget} active={studyView!=='cards'} studyView={studyView==='cards'?'notes':studyView} onStudyViewChange={setStudyView} key={record.id} courseId={record.workspaceId} learnerId={record.learnerId} sessionId={record.id} notebookEnabled={notebookEnabled} classChecksEnabled={classChecksEnabled} classroomRecord/></RetainedCourseView></CourseQuestionAssistantContext.Provider>
  {studyView==='materials'&&<ClassroomSavedMaterials id={record.id}/>}
  {studyView==='notes'&&!!record.marks?.length&&<section className="classroom-personal-marks" aria-label={uiText("课堂标记")}><h2>{uiText("课堂标记")}</h2><ul>{record.marks.map((m,i)=><li key={m.id??i} data-kind={m.type}>
   <Button variant="ghost" className="classroom-mark-time" aria-label={uiText("回听 {v0} 的标记", {v0: String(timeLabel(m.seconds*1000))})} onClick={()=>requestClassroomPlayback(record.id,m.seconds)}><Play data-icon="inline-start"/>{timeLabel(m.seconds*1000)}</Button>
   <p>{m.text}</p>{m.type==='question'&&<div className="classroom-mark-actions"><Button variant="ghost" onClick={()=>openLearningAssistant({scope:{workspaceId:record.workspaceId,context:{kind:'classroom',classroomId:record.id,atMs:Math.round(m.seconds*1000)},label:'本节课堂'},question:`请解释录音 ${timeLabel(m.seconds*1000)} 附近的内容，这是我没听懂的地方。`})}>{uiText("解释一下")}</Button>{classChecksEnabled&&<Button variant="ghost" onClick={()=>setStudyView('practice')}>{uiText("检查理解")}</Button>}
   </div>}
  </li>)}</ul></section>}
  <details hidden={studyView!=='notes'} className="classroom-review" onToggle={event=>setReviewOpen(event.currentTarget.open)}><summary>{uiText("课堂回顾")}<ChevronDown size={16} aria-hidden="true"/></summary>{reviewOpen&&<div className="classroom-review-content">
   {!!record.summary.length&&<section className="classroom-overview" aria-label={uiText("课堂概览")}>{record.summary.slice(0,6).map((text,i)=><p key={i}>{text}</p>)}</section>}
   <ClassroomLiveNotes workspaceId={record.workspaceId} sessionId={record.id} recap/>
  </div>}</details>
  {studyView==='practice'&&<RetestPanel compact initialRetestId={params.get('retest')??undefined} returnHref={`/classroom/${id}?${new URLSearchParams({...Object.fromEntries(params),view:'notes'})}`} courseId={record.workspaceId} enabled={retestsEnabled}/>}
 </ContentLearningLayout>}</ClassroomRecordingTools>}

 </main>;
}

type RecordingSlots={actions:React.ReactNode;media:React.ReactNode;returnHref:string;returnLabel:string};
export function ClassroomRecordingTools({record,title,backToCourse=false,fromLibrary=false,management,controls,playbackActive=true,children}:{record:ClassroomRecord;title?:string;backToCourse?:boolean;fromLibrary?:boolean;management?:React.ReactNode;controls?:React.ReactNode;playbackActive?:boolean;children?:(slots:RecordingSlots)=>React.ReactNode}){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[error,setError]=useState('');
 const audio=useRef<HTMLAudioElement>(null),at=useRef(0);
 useEffect(()=>{const seek=(event:Event)=>{const request=(event as CustomEvent<ClassroomPlaybackRequest>).detail;if(request?.sessionId!==record.id||record.state==='active'||!Number.isFinite(request.seconds))return;at.current=Math.max(0,request.seconds);setOpen(true);setError('');if(audio.current){if(audio.current.readyState>=1)audio.current.currentTime=at.current;audio.current.scrollIntoView?.({behavior:'smooth',block:'nearest'});}};window.addEventListener(CLASSROOM_PLAYBACK_EVENT,seek);return()=>window.removeEventListener(CLASSROOM_PLAYBACK_EVENT,seek);},[record.id,record.state]);
 useEffect(()=>{if(open)audio.current?.scrollIntoView?.({behavior:'smooth',block:'nearest'});},[open]);
 const playback=useContinuity(record.learnerId,{kind:'audio',workspaceId:record.workspaceId,sessionId:record.id,classroomId:record.id});
 useEffect(()=>{if(playback.restored?.entry&&at.current===0){at.current=playback.restored.entry.cursor.seconds??0;if(audio.current?.readyState&&audio.current.paused)audio.current.currentTime=at.current;}},[playback.restored]);
 useEffect(()=>{if(new URLSearchParams(location.search).get('activity')==='audio')setOpen(true);},[]);
 useEffect(()=>{if(!playbackActive)audio.current?.pause();},[playbackActive]);
 const source=`/api/v1/classrooms/${record.id}/recording`;
 const durationMismatch=record.uploadComplete!==false&&!!record.audioDurationMs&&!!record.clockDurationMs&&Math.abs(record.clockDurationMs-record.audioDurationMs)>1000;
 const returnHref=backToCourse&&record.courseId?`/courses/${record.courseId}`:fromLibrary?'/courses':'/home',returnLabel=uiText(backToCourse&&record.courseId?'返回课程':fromLibrary?'我的课程':'今日学习');
 const actions=<>{playbackActive&&<ReadingAudioToggle open={open} waiting={record.state==='active'} controls={`recording-${record.id}`} onClick={()=>{setOpen(!open);setError('');}}/>}{management}</>;
 const media=open&&<ReadingAudioPlayer className="course-learning-media" hidden={!playbackActive} id={`recording-${record.id}`} downloadHref={source+'?download=1'} ref={audio} controls preload="metadata" src={source} aria-label={uiText("课堂录音")} onLoadedMetadata={()=>{if(audio.current)audio.current.currentTime=at.current;}} onTimeUpdate={()=>{if(audio.current&&!audio.current.paused){at.current=audio.current.currentTime;playback.update({seconds:at.current});}}} onPause={()=>{if(audio.current){at.current=audio.current.currentTime;playback.update({seconds:at.current},audio.current.ended?'complete':'active');}}} onEnded={()=>playback.update({seconds:audio.current?.currentTime??0},'complete')} onError={()=>setError('录音暂时无法读取，请重试。')} notice={durationMismatch||error?<>{durationMismatch&&<p className="classroom-duration-notice" role="status"><AlertCircle size={14} aria-hidden="true"/><span>{uiText("录音")}{timeLabel(record.audioDurationMs!)} {uiText("· 录制计时")}{timeLabel(record.clockDurationMs!)}{uiText("，请回听核对是否完整。")}</span></p>}{error&&<p role="alert">{uiText.error(error)}<Button variant="ghost" onClick={()=>{setOpen(false);setError('');}}>{uiText("重试")}</Button></p>}</>:undefined}/>;
 return children?children({actions,media,returnHref,returnLabel}):<ContentLearningLayout title={title??record.title??uiText("课堂笔记")} courseTitle={record.courseTitle??returnLabel} returnHref={returnHref} returnLabel={returnLabel} actions={actions} controls={controls} media={media}>{null}</ContentLearningLayout>;
}
