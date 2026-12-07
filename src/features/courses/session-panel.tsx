'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {EnergyRecoveryLink} from '@/features/energy/client';
import {NoteDraft} from './note-draft';
import {TranscriptPreview} from './transcript-preview-view';
import {runNoteNavigation} from './note-edit-navigation';
import {CourseError,CourseLoading} from './common';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {TranscriptOrganizationPanel} from './transcript-organization-panel';
import {ReadingAudioPlayer,ReadingAudioToggle} from '@/components/ui/reading-audio-player';
import {CourseFlashcards} from './flashcards';
import {useContinuity} from '@/features/continuity/use-continuity';
import {ClassroomPersonalNotebook} from './notebook-cards';
import {NoteSource} from './note-source';
import type {CourseStudyView} from './study-tabs';
import {requestClassroomPlayback} from './classroom-events';
import React,{useContext,useCallback,useEffect,useRef,useState} from 'react';import {createPortal} from 'react-dom';import Link from 'next/link';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {ReadingNavigation,ReadingActions,ReadingAnchorsContext,SourceReadingAnchorsContext,type ReadingAnchorItem} from './reading-navigation';
import {MoreHorizontal} from 'lucide-react';
import {LoadingState} from '@/components/ui/loading-state';
import {SessionPreparation} from './session-preparation';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import dynamic from 'next/dynamic';
import {ClassCheckPanel} from './class-check-panel';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {CourseEditor} from './editor';import {NoteSettingsPanel} from './note-settings-panel';
import {sourceTimeUrl} from './link-contract';
import {courseRequest} from './client';import {timeLabel,noteSectionTitle,type SessionView,type CourseSession,type NoteSection,type TranscriptSlice} from './progressive-model';import type {CourseArtifact,CourseJob,CourseSource} from './model';
const SourceReviewPanel=dynamic(()=>import('@/features/documents/source-review-panel').then(module=>module.SourceReviewPanel),{ssr:false,loading:()=> <LoadingState label="正在读取原文…" skeleton/>});
const PracticePanel=dynamic(()=>import('@/features/quiz/practice-panel').then(module=>module.PracticePanel),{loading:()=> <LoadingState label="正在打开练习…" skeleton/>});
export function CourseSessionPanel({courseId,learnerId,sessionId,live=false,active=true,notebookEnabled=false,classChecksEnabled=false,classroomRecord=false,hideEmpty=false,toolsTarget,statusTarget,sectionTarget,mediaTarget,studyView,onStudyViewChange,onTranscript,onSource,onSessionChange,transcriptContent,onAvailable,learningState}:{courseId:string;learnerId:string;sessionId?:string;live?:boolean;active?:boolean;notebookEnabled?:boolean;classChecksEnabled?:boolean;classroomRecord?:boolean;hideEmpty?:boolean;toolsTarget?:HTMLElement|null;statusTarget?:HTMLElement|null;sectionTarget?:HTMLElement|null;mediaTarget?:HTMLElement|null;studyView?:CourseStudyView;onStudyViewChange?:(view:CourseStudyView)=>void;onTranscript?:(lines:TranscriptSlice[])=>void;onSource?:(source:CourseSource)=>void;onSessionChange?:(id:string)=>void;transcriptContent?:React.ReactNode;onAvailable?:(available:boolean)=>void;learningState?:{id:string;learnerId:string;artifacts:CourseArtifact[];jobs:CourseJob[]}}){
 const uiText = useUiText();

 const [sectionAnchors,setSectionAnchors]=useState<ReadingAnchorItem[]>([]);
 const [sessions,setSessions]=useState<CourseSession[]>([]),[listCursor,setListCursor]=useState<string>(),[selected,setSelected]=useState(sessionId??''),[view,setView]=useState<SessionView>(),[sectionId,setSectionId]=useState(''),[mode,setMode]=useState('notes'),[error,setError]=useState(''),[busy,setBusy]=useState(false),[newSections,setNewSections]=useState(0),[candidates,setCandidates]=useState<CourseArtifact[]>([]),[jobs,setJobs]=useState<CourseJob[]>([]);
 function changeReadingMode(next:string){void runNoteNavigation(()=>{setMode(next);onStudyViewChange?.(next==='transcript'?'materials':'notes');});}
 const [keepWaitingGame,setKeepWaitingGame]=useState(false),[settingsOpen,setSettingsOpen]=useState(false),[draftRevision,setDraftRevision]=useState(0);
 const gameStarted=useCallback(()=>setKeepWaitingGame(true),[]);
 const [exportTarget,setExportTarget]=useState<HTMLDivElement|null>(null);
 const readingMoreTrigger=useRef<HTMLButtonElement>(null);
 const continuePlayback=useRef(false),playbackRequest=useRef(0),actionLock=useRef(false);
 const invalidatePlayback=useCallback(()=>{playbackRequest.current++;},[]);const [pendingAction,setPendingAction]=useState(''),[actionError,setActionError]=useState('');
 const viewRef=useRef<SessionView|undefined>(undefined),terminal=useRef(false),readAbort=useRef<AbortController|undefined>(undefined);
 const availableRef=useRef(onAvailable);availableRef.current=onAvailable;
 const lock=useRef(false),seen=useRef(0),onTranscriptRef=useRef(onTranscript),lastSections=useRef<NoteSection[]>([]),mediaRef=useRef<HTMLAudioElement>(null);const [audioUrl,setAudioUrl]=useState(''),[source,setSource]=useState<CourseSource>(),[clips,setClips]=useState<Array<{url:string;startMs:number;endMs:number}>>([]),[clipIndex,setClipIndex]=useState(0);onTranscriptRef.current=onTranscript;
 useEffect(()=>{if(sessionId)setSelected(sessionId);},[sessionId]);
 useEffect(()=>{if(studyView)setMode(studyView==='materials'?'transcript':'notes');},[studyView]);
 useEffect(()=>{if(sessionId)return;let alive=true;void courseRequest<{items:CourseSession[];nextCursor?:string}>(courseId,'sessions').then(r=>{if(alive){setSessions(r.items);availableRef.current?.(r.items.length>0);setListCursor(r.nextCursor);setSelected(previous=>previous||r.items[0]?.id||'');}}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[courseId,sessionId]);
 const accept=useCallback((incoming:SessionView)=>{
  const previous=viewRef.current;if(previous?.session.id===incoming.session.id&&previous.session.revision>incoming.session.revision)return;
  setError('');terminal.current=!incoming.recordingUploadPending&&!['active','finishing'].includes(incoming.session.state)&&!incoming.sections.some(s=>s.generationId&&!s.note&&['queued','indexing','generating'].includes(s.state));availableRef.current?.(true);const same=previous?.session.id===incoming.session.id;
  const sections=same?[...new Map([...previous.sections,...incoming.sections].map(s=>[s.id,s])).values()].sort((a,b)=>a.startMs-b.startMs||a.ordinal-b.ordinal):incoming.sections;
  const transcript=same?[...new Map([...previous.transcript,...incoming.transcript].map(s=>[s.sequence,s])).values()].sort((a,b)=>a.sequence-b.sequence):incoming.transcript;
  lastSections.current=sections;const ready=sections.filter(s=>s.note).length;if(seen.current&&ready>seen.current)setNewSections(n=>n+ready-seen.current);seen.current=ready;
  const next={...incoming,sections,transcript,nextCursor:(incoming.sectionCount??sections.length)>sections.length?Math.max(...sections.map(s=>s.ordinal))+1:undefined,transcriptNextCursor:(incoming.transcriptCount??transcript.length)>transcript.length?Math.max(...transcript.map(s=>s.sequence))+1:undefined};viewRef.current=next;setView(next);
 },[]);
 useEffect(()=>{for(const section of view?.sections??[])if(section.note)trackLearningEvent('notes_ready',section.note.id);},[view?.sections]);
 const transcriptLines=view?.transcript;useEffect(()=>{if(transcriptLines)onTranscriptRef.current?.(transcriptLines);},[transcriptLines]);

 const refresh=useCallback(async()=>{
  if(!selected||lock.current)return;lock.current=true;const controller=new AbortController();readAbort.current=controller;
  try{const next=await courseRequest<SessionView>(courseId,`sessions/${selected}`,undefined,undefined,learnerId,controller.signal);if(!controller.signal.aborted){accept(next);setError('');return next;}}
  catch(error){if(!controller.signal.aborted)setError((error as Error).message);}
  finally{if(readAbort.current===controller){readAbort.current=undefined;lock.current=false;}}
 },[courseId,selected,learnerId,accept]);
 useEffect(()=>{
  setKeepWaitingGame(false);viewRef.current=undefined;terminal.current=false;setView(undefined);setSectionId(new URLSearchParams(location.search).get('section')??'');seen.current=0;setNewSections(0);setAudioUrl('');if(!selected)return;
  let alive=true,events:EventSource|undefined;
  void refresh().then(snapshot=>{
   if(!alive||!snapshot||terminal.current||typeof EventSource==='undefined')return;
   events=new EventSource(`/api/v1/workspaces/${courseId}/course/sessions/${selected}/events`);
   events.addEventListener('snapshot',event=>{if(alive){accept(JSON.parse((event as MessageEvent).data));if(terminal.current)events?.close();}});
  });
  const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!terminal.current)void refresh();},5000);
  const visible=()=>{if(document.visibilityState==='visible')void refresh();};document.addEventListener('visibilitychange',visible);
  return()=>{alive=false;readAbort.current?.abort();readAbort.current=undefined;lock.current=false;events?.close();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[courseId,selected,refresh,accept]);

 useEffect(()=>{if(!view||!sectionId||view.sections.some(section=>section.id===sectionId)||view.nextCursor===undefined)return;const abort=new AbortController();void courseRequest<SessionView>(courseId,`sessions/${selected}?cursor=${view.nextCursor}`,undefined,undefined,learnerId,abort.signal).then(accept).catch(cause=>{if(!abort.signal.aborted)setError(cause instanceof Error?cause.message:'暂时无法读取小节。');});return()=>abort.abort();},[view,sectionId,courseId,selected,learnerId,accept]);
 const chosen=view?.sections.find(s=>s.id===sectionId)??(sectionId&&view?.nextCursor!==undefined?undefined:view?.sections.find(s=>s.id===view.session.lastSectionId)??view?.sections.find(s=>s.note)??view?.sections[0]);
 const practiceVersion=classroomRecord&&typeof window!=='undefined'?new URLSearchParams(window.location.search).get('version')??undefined:undefined;
 const playback=useContinuity(live?undefined:learnerId,selected?{kind:'audio',workspaceId:courseId,sessionId:selected,...(classroomRecord?{classroomId:selected}:{})}:undefined);
 useEffect(()=>{
  invalidatePlayback();mediaRef.current?.pause();setAudioUrl('');setClips([]);setClipIndex(0);
  return invalidatePlayback;
 },[chosen?.id,invalidatePlayback]);
 const listenAction=useRef<()=>Promise<void>>(async()=>{});listenAction.current=listen;
 const audioAutoOpened=useRef('');
 useEffect(()=>{if(view?.session.id===selected&&new URLSearchParams(location.search).get('activity')==='audio'&&!classroomRecord&&audioAutoOpened.current!==selected){audioAutoOpened.current=selected;void listenAction.current().catch(e=>setActionError(e.message));}},[selected,view?.session.id,classroomRecord]);
 useEffect(()=>{const resumed=()=>{void refresh();};window.addEventListener('sushua:energy-resumed',resumed);window.addEventListener('classroom-record-updated',resumed);return()=>{window.removeEventListener('sushua:energy-resumed',resumed);window.removeEventListener('classroom-record-updated',resumed);};},[refresh]);
 const hasSections=!!view?.sections.length;
 const readySection=chosen?.note?chosen:view?.sections.find(section=>section.note);
 const notesProcessing=!!view&&['active','finishing'].includes(view.session.state);
 const sectionProcessing=!!chosen?.generationId&&!chosen.note&&['queued','indexing','generating','failed'].includes(chosen.state);
 const showPreparation=!live&&(sectionProcessing||keepWaitingGame&&(notesProcessing||!!readySection)||notesProcessing&&!chosen?.note&&!chosen?.error&&!['failed','ready'].includes(chosen?.state??''));
 const showDirectory=hasSections&&!!view&&((view.sectionCount??view.sections.length)>1||view.nextCursor!==undefined)&&(!['active','finishing'].includes(view.session.state)||view.sections.some(s=>s.note||s.state==='failed'));
 const readingId=chosen?.note?.id;
 const tabId=`session-view-${selected}`;


 useEffect(()=>{if(live||!active||!selected||!readingId||!!studyView&&studyView!=='notes')return;if(readingId===lastSections.current.filter(s=>s.note).at(-1)?.note?.id)setNewSections(0);if(mode!=='notes')return;let timer:ReturnType<typeof setTimeout>;const schedule=()=>{clearTimeout(timer);if(document.visibilityState==='hidden')return;timer=setTimeout(()=>{if(document.visibilityState!=='hidden')void courseRequest(courseId,`sessions/${selected}`,{action:'position',sectionId:chosen?.id}).catch(()=>{});},1000);};schedule();document.addEventListener('visibilitychange',schedule);return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',schedule);};},[live,active,courseId,selected,readingId,mode,chosen?.id,studyView]);
 async function act(fn:()=>Promise<unknown>,action=''){if(actionLock.current)return;actionLock.current=true;setBusy(true);setPendingAction(action);setActionError('');try{await fn();await refresh();if(classroomRecord)window.dispatchEvent(new Event('classroom-record-updated'));return true;}catch(e){setActionError((e as Error).message);return false;}finally{actionLock.current=false;setBusy(false);setPendingAction('');}}
 async function loadMore(kind:'sections'|'transcript'){if(!view)return;const cursor=kind==='sections'?`cursor=${view.nextCursor??0}`:`transcriptCursor=${view.transcriptNextCursor??0}`;const next=await courseRequest<SessionView>(courseId,`sessions/${selected}?${cursor}`);accept(next);}
 async function generateSectionNote(){if(!chosen)return;const actor=await ensureSiteAiConsent();if(actor!==learnerId)throw Error('学习身份已变化，请刷新页面。');await courseRequest(courseId,`sessions/${selected}/section-note`,{sectionId:chosen.id},undefined,learnerId);}
 async function learn(kind:'practice'|'cards'){if(!chosen||!await runNoteNavigation(()=>{}))return;if(kind==='cards'){window.location.assign(`/courses/${courseId}?tab=cards&session=${selected}&section=${chosen.id}`);return;}if(chosen.practiceHref){window.location.assign(chosen.practiceHref);return;}const result=await courseRequest<{href:string}>(courseId,`sessions/${selected}/learn`,{sectionId:chosen.id,kind},`section:${chosen.id}:${kind}`);window.location.assign(result.href);}
 const sourceAnchors=useContext(SourceReadingAnchorsContext)?.items??[],anchors=mode==='notes'?sectionAnchors:sourceAnchors;
 const sectionPicker=view&&(showDirectory||anchors.length>0)&&<ReadingNavigation anchors={anchors} label={uiText("小节")} items={view.sections.map((s,i)=>({id:s.id,title:noteSectionTitle(s,`小节 ${i+1}`)}))} selected={chosen?.id??''} busy={busy} more={view.nextCursor!==undefined} onMore={()=>void act(()=>loadMore('sections'))} onSelect={id=>void runNoteNavigation(()=>{setSectionId(id);const url=new URL(location.href);url.searchParams.set('section',id);history.replaceState(null,'',url);})}/>;
 const readEditorState=useCallback(async()=>{const detail=await courseRequest<{artifacts:CourseArtifact[];jobs:CourseJob[]}>(courseId,'',undefined,undefined,learnerId);setCandidates(detail.artifacts.filter(a=>a.body.noteRole==='organization-preview'&&a.body.previewState==='pending'));setJobs(detail.jobs);},[courseId,learnerId]);
 const editorSaved=useCallback(async()=>{await readEditorState();await refresh();},[readEditorState,refresh]);
 useEffect(()=>{
  if(learningState?.id===courseId&&learningState.learnerId===learnerId){setCandidates(learningState.artifacts.filter(a=>a.body.noteRole==='organization-preview'&&a.body.previewState==='pending'));setJobs(learningState.jobs);}
  else if(selected)void readEditorState().catch(error=>setError(error.message));
 },[selected,courseId,learnerId,learningState,readEditorState]);
 useEffect(()=>{if(!selected)return;const timer=setInterval(()=>{if(document.visibilityState==='visible'&&jobs.some(j=>j.kind==='note'&&['queued','running'].includes(j.state)))void editorSaved().catch(e=>setError(e.message));},2500);return()=>clearInterval(timer);},[selected,jobs,editorSaved]);
 async function listen(){
  if(!view||!chosen)return;const request=++playbackRequest.current;continuePlayback.current=false;
  const media=await courseRequest<{clips:Array<{url:string;startMs:number;endMs:number}>}>(courseId,`sessions/${selected}/media?startMs=${chosen.startMs}&endMs=${chosen.endMs}`);
  if(request!==playbackRequest.current)return;
  if(media.clips.length){setClips(media.clips);setClipIndex(0);setAudioUrl(media.clips[0].url);return;}
  const result=await courseRequest<{chunks:Array<{url:string;mime:string}>}>(courseId,`recording-chunks?session=${selected}`);
  if(request!==playbackRequest.current)return;
  if(!result.chunks.length)throw Error('录音尚未同步，请稍后回听。');
  const bytes:Blob[]=[];
  for(const chunk of result.chunks){const response=await fetch(chunk.url);if(request!==playbackRequest.current)return;if(!response.ok)throw Error('录音暂时无法读取。');bytes.push(await response.blob());}
  if(request!==playbackRequest.current)return;
  setClips([]);setClipIndex(0);setAudioUrl(URL.createObjectURL(new Blob(bytes,{type:result.chunks[0].mime})));
 }

 useEffect(()=>()=>{if(audioUrl.startsWith('blob:'))URL.revokeObjectURL(audioUrl);},[audioUrl]);
 useEffect(()=>{if(!active||studyView&&!['notes','materials'].includes(studyView)){playbackRequest.current++;mediaRef.current?.pause();}},[active,studyView]);
 const recordingPlayer=!classroomRecord&&audioUrl&&chosen&&<ReadingAudioPlayer id={`session-recording-${selected}`} ref={mediaRef} controls src={audioUrl} onLoadedMetadata={()=>{const audio=mediaRef.current;if(audio){const absolute=playback.restored?.entry?.cursor.seconds;const start=absolute!==undefined&&absolute*1000>=chosen.startMs&&absolute*1000<chosen.endMs?absolute*1000:chosen.startMs;audio.currentTime=clips.length?Math.max(0,(start-clips[clipIndex].startMs)/1000):start/1000;if(continuePlayback.current){continuePlayback.current=false;void audio.play().catch(()=>setError('请点击播放，继续回听。'));}}}} onTimeUpdate={()=>{if(mediaRef.current&&!mediaRef.current.paused)playback.update({seconds:(clips[clipIndex]?.startMs??0)/1000+mediaRef.current.currentTime});}} onPause={()=>{if(mediaRef.current)playback.update({seconds:(clips[clipIndex]?.startMs??0)/1000+mediaRef.current.currentTime},mediaRef.current.ended&&clipIndex+1>=clips.length?'complete':'active');}} onEnded={()=>{if(clipIndex+1<clips.length){continuePlayback.current=true;setClipIndex(i=>i+1);setAudioUrl(clips[clipIndex+1].url);}}} aria-label={uiText("原课录音回听")}/>;
 const sessionStatus=view&&!showPreparation&&!view.recordingUploadPending&&!['complete','partial'].includes(view.session.state)&&(!['active','finishing'].includes(view.session.state)||view.preparedThroughMs>0)&&<p className="course-session-overview" role="status">{['active','finishing'].includes(view.session.state)?uiText("已整理至 {v0}{v1}", {v0: String(timeLabel(view.preparedThroughMs)),v1: String(view.recordingAvailable===false&&view.session.kind==='classroom'?'':uiText(" · 正在继续"))}):view.session.state==='cancelled'?uiText("已停止 · 已整理至 {v0}", {v0: String(timeLabel(view.preparedThroughMs))}):uiText("整理完成 · {v0}", {v0: String(timeLabel(view.preparedThroughMs))})}</p>;
 const sourceNoteActions=view&&studyView&&<>
  <ActionMenuItem onSelect={()=>setSettingsOpen(true)}>{uiText("笔记设置")}</ActionMenuItem>
  {!sectionTarget&&!live&&!classroomRecord&&!['bilibili','video'].includes(view.session.kind)&&<ActionMenuItem disabled={busy||view.recordingAvailable===false} onSelect={()=>void act(listen,'listen')}>{view.recordingAvailable===false?uiText("暂无录音"):pendingAction==='listen'?uiText("正在读取录音…"):uiText("回听录音")}</ActionMenuItem>}
  {chosen&&view.session.sourceUrl&&<ActionMenuItem asChild><a href={sourceTimeUrl(view.session.sourceUrl,chosen.startMs)} target="_blank" rel="noreferrer">{uiText("在原课查看此小节")}</a></ActionMenuItem>}
  {view.session.sourceDocumentId&&<ActionMenuItem asChild><Link href={`/learn/${courseId}?document=${view.session.sourceDocumentId}&view=source`}>{uiText("查看原课")}</Link></ActionMenuItem>}
 </>;
 const readingTools=view&&<div className="course-session-tools course-reading-tools">
 {mode==='notes'&&chosen?.note&&!showPreparation&&!live&&(!studyView||studyView==='notes')&&<><Button className="course-reading-practice" disabled={busy} onClick={()=>void act(()=>learn('practice'),'practice')}>{pendingAction==='practice'?uiText("正在准备练习…"):chosen.practiceHref?uiText("开始练习"):uiText("准备练习")}</Button><Button className="course-reading-cards" variant="outline" disabled={busy} onClick={()=>void act(()=>learn('cards'),'cards')}>{pendingAction==='cards'?uiText("正在准备闪卡…"):uiText("生成闪卡")}</Button></>}
 {newSections>0&&<Button variant="secondary" onClick={()=>void runNoteNavigation(()=>{setSectionId(lastSections.current.filter(section=>section.note).at(-1)?.id??'');setMode('notes');setNewSections(0);})}>{uiText("有")}{newSections} {uiText("个新小节")}</Button>}
 <div className="course-session-export" ref={setExportTarget}/>
 <ActionMenu trigger={<Button ref={readingMoreTrigger} className="course-reading-more" variant="ghost" size="icon" aria-label={uiText("更多学习操作")}><MoreHorizontal/></Button>}>
  <ActionMenuItem onSelect={()=>changeReadingMode(mode==='notes'?'transcript':'notes')}>{mode==='notes'?uiText("查看转写原文"):uiText("返回笔记")}</ActionMenuItem>
  <ActionMenuItem onSelect={()=>setSettingsOpen(true)}>{uiText("笔记设置")}</ActionMenuItem>
  {!live&&view.session.kind==='classroom'&&<ActionMenuItem disabled={busy||view.recordingAvailable===false} onSelect={()=>void act(listen,'listen')}>{view.recordingAvailable===false?uiText("暂无录音"):pendingAction==='listen'?uiText("正在读取录音…"):uiText("回听")}</ActionMenuItem>}
  {!live&&chosen&&view.session.sourceUrl&&<ActionMenuItem asChild><a href={sourceTimeUrl(view.session.sourceUrl,chosen.startMs)} target="_blank" rel="noreferrer">{uiText("在原课查看此小节")}</a></ActionMenuItem>}
  {!live&&view.session.sourceDocumentId&&<ActionMenuItem asChild><Link href={`/learn/${courseId}?document=${view.session.sourceDocumentId}&view=source`}>{uiText("查看原课")}</Link></ActionMenuItem>}
 </ActionMenu>
 </div>;
 if(!selected&&!sessions.length&&hideEmpty&&!error)return null;
 if(!selected&&!sessions.length)return <section className="course-progressive-empty"><CourseError message={uiText.error(error)}/><NoteSettingsPanel courseId={courseId}/></section>;
 return <ReadingAnchorsContext.Provider value={setSectionAnchors}><section className="course-session-panel" aria-label={uiText("分章学习笔记")}>
 {!sessionId&&(sessions.length>1||listCursor)&&<div className="course-session-select">{sessions.length>1&&<label>{uiText("切换课次")}<select className="v2-select" value={selected} onChange={e=>{const id=e.target.value;void runNoteNavigation(()=>{setSelected(id);onSessionChange?.(id);});}}>{sessions.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}{listCursor&&<Button variant="ghost" onClick={()=>void act(async()=>{const r=await courseRequest<{items:CourseSession[];nextCursor?:string}>(courseId,`sessions?cursor=${listCursor}`);setSessions(s=>[...s,...r.items]);setListCursor(r.nextCursor);})}>{uiText("更多课次")}</Button>}</div>}
 <CourseError message={uiText.error(error)}/>
 {!view&&!error&&<CourseLoading label={uiText("正在读取学习内容")}/>}
 {recordingPlayer&&(mediaTarget?createPortal(recordingPlayer,mediaTarget):recordingPlayer)}
 {view&&<>{chosen?.errorCode&&['energy_insufficient','energy_confirmation_required'].includes(chosen.errorCode)&&<div className="course-note-energy-notice" role="status"><span>{uiText("体力不足，已有内容可读。")}</span><EnergyRecoveryLink code={chosen.errorCode} compact requestId={chosen.resumeRequestId} work={chosen.resumeWork}/></div>}{sectionTarget&&chosen&&createPortal(<div className="course-section-heading course-section-header-controls">{sectionPicker}<p className="course-section-meta">{timeLabel(chosen.startMs)}–{timeLabel(chosen.endMs)}</p>{!live&&!classroomRecord&&!['bilibili','video'].includes(view.session.kind)&&view.recordingAvailable!==false&&<ReadingActions><ReadingAudioToggle open={!!audioUrl} pending={pendingAction==='listen'} disabled={busy} controls={audioUrl?`session-recording-${selected}`:undefined} onClick={()=>{if(audioUrl){mediaRef.current?.pause();setAudioUrl('');}else void act(listen,'listen');}}/></ReadingActions>}</div>,sectionTarget)}{statusTarget?createPortal(sessionStatus,statusTarget):sessionStatus}
 {!studyView&&(toolsTarget?createPortal(readingTools,toolsTarget):readingTools)}
 <NoteSettingsPanel compact hideTrigger returnFocusRef={readingMoreTrigger} open={settingsOpen} onOpenChange={setSettingsOpen} courseId={courseId} sessionId={selected} initial={view.session.settings} revision={view.session.settingsRevision} durationMs={view.session.durationMs}/>
 {actionError&&<div className="course-action-error"><CourseError message={actionError}/></div>}
 {studyView==='cards'?<div className="course-section-flashcards">{chosen?.documentVersionId?<CourseFlashcards courseId={courseId} documents={[]} documentVersionId={chosen.documentVersionId} section={{learnerId,sessionId:selected,sectionId:chosen.id}}/>:<p className="course-section-wait">{uiText("笔记整理好后即可生成闪卡。")}</p>}</div>:studyView==='practice'?<section className="course-section-study" aria-label={uiText("本节练习")}>
  {chosen&&(!sectionTarget&&sectionPicker||newSections>0)&&<div className="course-section-heading">{!sectionTarget&&sectionPicker}{newSections>0&&<Button variant="ghost" onClick={()=>void runNoteNavigation(()=>{setSectionId(lastSections.current.filter(section=>section.note).at(-1)?.id??'');setNewSections(0);})}>{uiText("有")}{newSections} {uiText("个新小节")}</Button>}</div>}
  {chosen?.note&&chosen.documentVersionId?<PracticePanel key={`${learnerId}:${selected}:${chosen.id}:${chosen.documentVersionId}:${practiceVersion??''}`} workspaceId={courseId} expectedLearnerId={learnerId} documentVersionId={practiceVersion?undefined:chosen.documentVersionId} questionVersionId={practiceVersion} entryContext={practiceVersion?'review':undefined} taskSessionKey={practiceVersion?`class-check:${selected}:${practiceVersion}`:`section:${selected}:${chosen.id}`} embedded active={active} tutoringEnabled classroomId={classroomRecord?selected:undefined} returnHref={classroomRecord?`/classroom/${selected}?view=notes`:`/courses/${courseId}?tab=notes&session=${selected}&section=${chosen?.id}`}/>:<div className="course-study-empty"><h2>{uiText("笔记整理好后即可开始练习")}</h2></div>}
  {classroomRecord&&!practiceVersion&&<ClassCheckPanel historyOnly compact courseId={courseId} learnerId={learnerId} sessionId={selected} onReviewSection={(item,play)=>void runNoteNavigation(()=>{setSectionId(item.sectionId);setMode('notes');onStudyViewChange?.('notes');if(play)requestClassroomPlayback(selected,item.startMs/1000);})}/>}
 </section>:<div role="region" id={`${tabId}-panel`} aria-label={mode==='notes'?uiText("小节笔记"):uiText("课程转写")}>{mode==='transcript'?<div className="course-transcript-list"><TranscriptPreview slices={view.transcriptPreviews} classroom={view.session.kind==='classroom'}/>{transcriptContent??(live?<>{view.transcript.filter(line=>view.session.kind!=='classroom'||line.text.trim()||line.state!=='ready').map(line=><p key={line.sequence}><time>{timeLabel(line.startMs)}</time>{line.text||uiText("这一段没有识别到文字。")}</p>)}</>:<TranscriptOrganizationPanel key={`${learnerId}:${selected}`} workspaceId={courseId} learnerId={learnerId} sessionId={selected} lines={view.transcript} sectionId={chosen?.id} sectionPicker={sectionTarget?undefined:sectionPicker}/>)}{!chosen&&view.transcriptNextCursor!==undefined&&<Button variant="outline" onClick={()=>void act(()=>loadMore('transcript'))}>{uiText("更多转写")}</Button>}</div>:<div className="course-section-layout"><div className="course-section-content">{chosen&&(!showPreparation||!!chosen.generationId&&!keepWaitingGame)&&(!sectionTarget||!!studyView&&newSections>0)&&<div className="course-section-heading">{!sectionTarget&&sectionPicker}{studyView&&newSections>0&&<Button variant="ghost" onClick={()=>void runNoteNavigation(()=>{setSectionId(lastSections.current.filter(section=>section.note).at(-1)?.id??'');setNewSections(0);})}>{uiText("有")}{newSections} {uiText("个新小节")}</Button>}{!sectionTarget&&<p className="course-section-meta">{timeLabel(chosen.startMs)}–{timeLabel(chosen.endMs)}</p>}</div>}{showPreparation&&chosen?.generationId&&!keepWaitingGame?<NoteDraft key={chosen.generationId} workspaceId={courseId} learnerId={learnerId} kind="section" id={chosen.generationId} onReady={()=>void refresh()} onSource={s=>onSource?onSource(s):setSource(s)} onRetry={()=>void act(generateSectionNote,'note').then(ok=>{if(ok)setDraftRevision(n=>n+1);})} retrying={busy} refreshRevision={draftRevision}/>:showPreparation?<SessionPreparation view={view} error={uiText.error(error)} onStart={gameStarted} onRead={()=>{if(readySection)setSectionId(readySection.id);setKeepWaitingGame(false);}}/>:chosen?.note?<><CourseEditor sectionReading hasSourceView={!!studyView} practiceHref={!studyView?chosen.practiceHref:undefined} trackReading={active&&!live} continuityTarget={{kind:'note',workspaceId:courseId,sessionId:selected,sectionId:chosen.id,noteId:chosen.note.id,...(classroomRecord?{classroomId:selected}:{})}} onPractice={!live&&!studyView?()=>void act(()=>learn('practice'),'practice'):undefined} readingView exportInMenu={!!studyView} menuItems={sourceNoteActions} menuTriggerRef={studyView?readingMoreTrigger:undefined} exportTarget={studyView?undefined:exportTarget} key={chosen.note.id} courseId={courseId} learnerId={learnerId} note={chosen.note} notebookEnabled={notebookEnabled} onSource={s=>onSource?onSource(s):setSource(s)} onSaved={()=>void editorSaved().catch(e=>setError(e.message))} candidates={candidates.filter(c=>c.body.targetNoteId===chosen.note?.id)} jobs={jobs}/>{!live&&!classroomRecord&&view.session.marks.filter(m=>m.type==='question'&&m.seconds*1000>=chosen.startMs&&m.seconds*1000<=chosen.endMs).map((m,i)=><div className="course-question-recommendation" key={i}><strong>{uiText("因为你标记了疑问")}</strong><p>{timeLabel(m.seconds*1000)} · {m.text}</p><Button variant="ghost" onClick={()=>void act(()=>learn('practice'),'practice')}>{uiText("练习这一小节")}</Button></div>)}</>:chosen?.error||chosen?.state==='failed'||chosen?.state==='ready'||!['active','finishing'].includes(view.session.state)?<div className="course-study-empty"><h2>{uiText("暂无笔记")}</h2>{chosen&&!live&&<Button disabled={busy||view.session.state==='cancelled'} onClick={()=>void act(generateSectionNote,'note')}>{pendingAction==='note'?uiText("正在准备…"):uiText("生成笔记")}</Button>}</div>:chosen?.generationId?<NoteDraft key={chosen.generationId} workspaceId={courseId} learnerId={learnerId} kind="section" id={chosen.generationId} onReady={()=>void refresh()} onSource={s=>onSource?onSource(s):setSource(s)}/>:<LoadingState label={uiText("正在读取小节笔记…")}/>}</div></div>}</div>}{classroomRecord&&notebookEnabled&&!chosen?.note&&view.session.notebookId&&<ClassroomPersonalNotebook workspaceId={courseId} learnerId={learnerId} id={view.session.notebookId}/>}
 {!live&&mode==='notes'&&!studyView&&view.session.kind==='classroom'&&<ClassCheckPanel onReviewSection={classroomRecord?(item,play)=>void runNoteNavigation(()=>{setSectionId(item.sectionId);setMode('notes');if(play){requestClassroomPlayback(selected,item.startMs/1000);return;}document.getElementById(`${tabId}-panel`)?.scrollIntoView({block:'start',behavior:'smooth'});}):undefined} compact={classroomRecord} courseId={courseId} learnerId={learnerId} sessionId={selected} enabled={classChecksEnabled} notesProcessing={['active','finishing'].includes(view.session.state)} refreshRevision={`${view.session.revision}:${view.sections.map(s=>s.state).join(',')}`}/>}
 </>}
 <Dialog open={!!source} onOpenChange={open=>{if(!open)setSource(undefined);}}><DialogContent className="v2-source-dialog"><DialogHeader><DialogTitle>{source?.title??uiText("原课来源")}</DialogTitle><DialogDescription>{uiText("查看原始转写与时间位置。")}</DialogDescription></DialogHeader>{source&&<NoteSource key={source.id} source={source}><SourceReviewPanel documentVersionId={source.documentVersionId} initialBlockId={source.id}/></NoteSource>}</DialogContent></Dialog>
 </section></ReadingAnchorsContext.Provider>;
}
