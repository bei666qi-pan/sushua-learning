'use client';
import {LanguageSwitch} from '@/i18n/client';
import {useUiText} from '@/i18n/text';

import {CourseSessionPanel} from './session-panel';
import {NoteSettingsPanel} from './note-settings-panel';
import {DEFAULT_NOTE_SETTINGS,type NoteSettings} from './progressive-model';
import {useNotebook} from './use-notebook';
import {toggleLineMarker} from './notebook-model';
import {importHref} from '../uploads/import-session';
import React, {useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import {useRouter, useSearchParams} from 'next/navigation';
import {Mic, Star, HelpCircle, Camera, ArrowLeft, BookOpen, Check} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {CourseError, CourseLoading} from './common';
import {courseRequest} from './client';
import {CourseRecorder, type ClassMarker, type CourseRecorderHandle} from './recorder';
import {createWorkspaceClient} from '@/features/workspace/client';
import type {CourseDetail} from './model';
import type {CourseSummary} from './library';
import {uploadWorkspaceFile} from '@/features/uploads/client';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {bindLiveMark, fillMarkerText, liveTranscriptPayload, restoreLiveNotes, toggleImportant, type ClassContext, type LiveNote} from './live-notes';
import {LiveTranscriptPanel} from './live-transcript-panel';

function clockLabel(total: number) {
  const seconds = Math.max(0, Math.floor(total));
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
}

export function CourseClassroom({notebookEnabled=false,progressiveEnabled=false}:{notebookEnabled?:boolean;progressiveEnabled?:boolean}={}) {
 const uiText = useUiText();

  const params = useSearchParams(), router = useRouter();
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [courseId, setCourseId] = useState(params.get('course') ?? '');
  const [course, setCourse] = useState<CourseDetail>();
  const [newTitle, setNewTitle] = useState('');
  const [lesson, setLesson] = useState('');
  const [startRequest, setStartRequest] = useState(0);
  const [active, setActive] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [recordState, setRecordState] = useState('idle');
  const [markers, setMarkers] = useState<ClassMarker[]>([]);
  const [materials, setMaterials] = useState<string[]>([]);
  const [lines, setLines] = useState<LiveNote[]>([]);
  const [liveStatus, setLiveStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [notebookId,setNotebookId]=useState('');
  const [sessionId,setSessionId]=useState('');
  const [noteSettings,setNoteSettings]=useState<NoteSettings>(DEFAULT_NOTE_SETTINGS);
  const notebook=useNotebook(courseId,course?.learnerId??'',notebookEnabled?notebookId:'');
  const camera = useRef<HTMLInputElement>(null), lock = useRef(false), creation = useRef<{title: string; key: string} | undefined>(undefined);
  const recorderRef = useRef<CourseRecorderHandle>(null);
  const markersRef = useRef<ClassMarker[]>([]);
  const materialsRef = useRef<string[]>([]);
  const linesRef = useRef<LiveNote[]>([]);
  const lessonRef = useRef('');
  const newTitleRef = useRef('');
  lessonRef.current = lesson;
  newTitleRef.current = newTitle;

  function commitMarkers(next: ClassMarker[] | ((current: ClassMarker[]) => ClassMarker[])) {
    const value = typeof next === 'function' ? next(markersRef.current) : next;
    if (value === markersRef.current) return;
    markersRef.current = value;
    setMarkers(value);
  }
  function commitMaterials(next: string[] | ((current: string[]) => string[])) {
    const value = typeof next === 'function' ? next(materialsRef.current) : next;
    materialsRef.current = value;
    setMaterials(value);
  }
  function commitLines(next: LiveNote[]) {
    linesRef.current = next;
    setLines(next);
  }
  function snapshot(): ClassContext {
    const marks = fillMarkerText(markersRef.current, linesRef.current);
    if (marks !== markersRef.current) { markersRef.current = marks; setMarkers(marks); }
    return {...(notebookEnabled&&notebookId?{notebookId}:{}),title: lessonRef.current || newTitleRef.current || '课堂录音', marks, materialVersionIds: materialsRef.current, liveTranscript: liveTranscriptPayload(linesRef.current, marks)};
  }

  useEffect(() => {
    void courseRequest<{items: CourseSummary[]}>('').then(result => {
      setCourses(result.items.filter(item => !item.archived));
      if (result.items.filter(item => !item.archived).length === 1) setCourseId(previous => previous || result.items.find(item => !item.archived)!.id);
    }).catch(cause => setError(cause.message)).finally(() => setLoaded(true));
  }, []);
  useEffect(() => {
    if (!courseId) { setCourse(undefined); return; }
    let alive = true;
    void courseRequest<CourseDetail>(courseId).then(detail => {
      if (!alive) return;
      setCourse(detail);
      setLesson(previous => previous.trim() ? previous : `${detail.title} · 第 ${detail.artifacts.filter(item => item.kind === 'recording').length + 1} 节`);
      try {
        const draft = JSON.parse(localStorage.getItem(`sushua.class:${courseId}`) ?? 'null');
        if (draft) {
          commitMarkers(draft.markers ?? []);
          commitMaterials(draft.materials ?? []);
          commitLines(restoreLiveNotes(draft.lines));
          setLesson(draft.lesson ?? '');
          if(notebookEnabled)setNotebookId(draft.notebookId??'');
          setNotice('已恢复上次填写的课堂信息。');
        }
      } catch { /* a damaged draft must not block the class */ }
    }).catch(cause => setError(cause.message));
    return () => { alive = false; };
  }, [courseId,notebookEnabled]);
  useEffect(() => {
    if (!active || !courseId) return;
    try { localStorage.setItem(`sushua.class:${courseId}`, JSON.stringify({markers, materials, lesson, notebookId, lines: lines.filter(line => line.status === 'done' && line.text.trim())})); }
    catch { setError('课堂标记未能保存到此设备，请检查浏览器存储。'); }
  }, [active, courseId, markers, materials, lesson, lines,notebookId]);
  useEffect(() => { commitMarkers(current => fillMarkerText(current, lines)); }, [lines]);

  useEffect(()=>{if(!progressiveEnabled||!sessionId)return;const timer=setTimeout(()=>{void courseRequest(courseId,`sessions/${sessionId}`,{marks:markers,materialVersionIds:materials}).catch(e=>setError(e.message));},700);return()=>clearTimeout(timer);},[progressiveEnabled,courseId,sessionId,markers,materials]);
  async function enter() {
    if (lock.current || !courseId && !newTitle.trim()) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (!await ensureSiteAiConsent()) return;
      let id = courseId;
      if (!id) {
        const title = newTitle.trim();
        if (creation.current?.title !== title) creation.current = {title, key: crypto.randomUUID()};
        const created = await createWorkspaceClient().create({title, visibility: 'private'}, creation.current.key);
        id = created.id;
        setCourseId(id);
        setCourses(all => all.some(item => item.id === id) ? all : [...all, {id: created.id, title: created.title, archived: false, documentCount: 0, dueCount: 0}]);
        window.dispatchEvent(new Event('study-library-changed'));
      }
      if(notebookEnabled){
        const detail=await courseRequest<CourseDetail>(id);setCourse(detail);
        if(!notebookId){const pendingKey=`sushua.notebook:${detail.learnerId}:${id}:class-init`;const createdId=localStorage.getItem(pendingKey)??crypto.randomUUID();localStorage.setItem(pendingKey,createdId);await courseRequest(id,'notebooks',{id:createdId,version:0,cards:[]},undefined,detail.learnerId);setNotebookId(createdId);}
      }
      setLesson(previous => previous.trim() || `${course?.title || newTitle.trim()} · 第 1 节`);
      setStartRequest(count => count + 1);
      setActive(true);
      const url = new URL(location.href);
      url.searchParams.set('course', id);
      history.replaceState(null, '', url);
    } catch (cause) { setError((cause as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  async function mark(type: ClassMarker['type']) {
    const flushed = await recorderRef.current?.flush() ?? null;
    const draft = bindLiveMark({type, seconds, flushed, notes: linesRef.current});
    const marker = {id: crypto.randomUUID(), ...draft};
    commitMarkers(current => [...current, marker]);
    const when = clockLabel(marker.seconds);
    setNotice(draft.text === '重点' || draft.text === '这里没听懂' || draft.text === '正在转写…' ? `已标记 ${when}，整理时会优先使用。` : `已标记 ${when}「${draft.text}」，这句会优先整理。`);
  }
  function star(sequence: number) {
    const line = linesRef.current.find(item => item.sequence === sequence);
    if (!line) return;
    const next = toggleImportant(markersRef.current, line, crypto.randomUUID());
    commitMarkers(next);
    setNotice(next.length > markersRef.current.length || next.some(item => item.sequence === sequence && item.type === 'important') ? `已把「${(line.text || '这一句').slice(0, 40)}」标为重点。` : '已取消这个重点。');
  }
  async function photo(file?: File) {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      const uploaded = await uploadWorkspaceFile({workspaceId: courseId, file, key: crypto.randomUUID(), mode: 'study_material'});
      commitMaterials(ids => [...ids, uploaded.documentVersionId]);
      setNotice(`已保存「${file.name}」，随课堂一起整理。`);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  if (!loaded) return <main className="v2-page"><CourseLoading/></main>;
  return <main className={`v2-classroom ${active ? 'is-active' : ''} ${notebookEnabled?'has-notebook':''}`}>
    <header><Link href={active ? `/courses/${courseId}` : '/home'} onClick={event => { if (active && ['recording', 'paused'].includes(recordState) && !confirm('录音尚未结束。离开后录音会停止，已保存的片段可以恢复，确定离开？')) event.preventDefault(); }}><ArrowLeft size={18}/>{active ? uiText("返回课程") : uiText("返回今日学习")}</Link>{active && <span>{uiText("课堂录音")}</span>}<LanguageSwitch/></header>
    <CourseError message={uiText.error(error)}/>
    {error && !active && courseId && <Link className="v2-text-link" href={`/courses/${courseId}?tab=materials&import=1`}>{uiText("上传音频文件")}</Link>}
    {!active ? <section className="v2-class-setup"><span className="v2-class-icon"><Mic size={30}/></span><h1>{uiText("开始上课")}</h1><p>{uiText("选择课程，开始录音。录音过程中会实时转写，并可以标记重点。")}</p><div className="v2-form"><label>{uiText("课程")}<select className="v2-select" disabled={busy} value={courseId} onChange={event => { setCourseId(event.target.value); setLesson(''); commitMarkers([]); commitMaterials([]); commitLines([]); setLiveStatus(''); setNotice('');setNotebookId(''); }}><option value="">{uiText("新建一门课程")}</option>{courses.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>{!courseId && <Input disabled={busy} aria-label={uiText("新课程名称")} placeholder={uiText("例如：国际贸易")} value={newTitle} maxLength={80} onChange={event => { setNewTitle(event.target.value); if (!lesson || lesson === `${newTitle} · 第 1 节`) setLesson(event.target.value ? `${event.target.value} · 第 1 节` : ''); }}/>}<label>{uiText("本节名称（可修改）")}<Input disabled={busy} value={lesson} aria-label={uiText("本节课名称")} placeholder={uiText("例如：国际贸易 · 第 6 节")} maxLength={100} onChange={event => setLesson(event.target.value)}/></label>{course?.documents.length ? <details><summary>{uiText("关联已有课件（选填）")}</summary>{course.documents.filter(document => document.mode !== 'question_bank').map(document => <label className="v2-material-choice" key={document.id}><input type="checkbox" disabled={materials.length >= 9 && !materials.includes(document.versionId)} checked={materials.includes(document.versionId)} onChange={event => commitMaterials(ids => event.target.checked ? [...ids, document.versionId] : ids.filter(id => id !== document.versionId))}/>{document.title}</label>)}</details> : null}<>{progressiveEnabled&&<NoteSettingsPanel courseId={courseId} onChange={setNoteSettings}/>}</><Button size="lg" disabled={busy || !courseId && !newTitle.trim()} onClick={() => void enter()}><Mic/>{busy ? uiText("正在准备…") : uiText("开始录音")}</Button></div><p className="v2-muted">{uiText("已有课件？也可以")}<Link href={importHref({workspace: courseId || undefined, title: courseId ? undefined : newTitle, returnTo: courseId ? `/classroom?course=${courseId}` : '/classroom'})}>{uiText("直接导入资料")}</Link>。</p></section> : <section className="v2-class-session"><div className="v2-class-title"><BookOpen size={20}/><h1>{lesson || course?.title || newTitle}</h1><span>{materials.length ? uiText("已关联 {v0} 份课件", {v0: String(materials.length)}) : uiText("未关联课件")}</span></div><CourseRecorder progressiveEnabled={progressiveEnabled} noteSettings={noteSettings} onSession={setSessionId} ref={recorderRef} key={courseId} courseId={courseId} startRequest={startRequest} onStartError={message => { setError(message); setActive(false); }} classroom={{title: lesson || newTitle || '课堂录音', marks: markers, materialVersionIds: materials}} getClassroom={snapshot} onTime={setSeconds} onState={setRecordState} onTranscript={commitLines} onLiveStatus={setLiveStatus} beforeUpload={notebookEnabled?notebook.flush:undefined} onSaved={() => { if(notebookEnabled&&course?.learnerId)localStorage.removeItem(`sushua.notebook:${course.learnerId}:${courseId}:class-init`);localStorage.removeItem(`sushua.class:${courseId}`); router.push(`/courses/${courseId}?tab=notes${sessionId?`&session=${encodeURIComponent(sessionId)}`:''}`); }}/>{progressiveEnabled&&sessionId?<CourseSessionPanel courseId={courseId} learnerId={course?.learnerId??''} sessionId={sessionId} live notebookEnabled={notebookEnabled} onTranscript={slices=>commitLines(slices.map(s=>({sequence:s.sequence,startSeconds:s.startMs/1000,endSeconds:s.endMs/1000,text:s.text,status:s.text?'done':'pending'})))} transcriptContent={<LiveTranscriptPanel lines={lines} markers={markers} onToggle={star} status={liveStatus} notebook={notebookEnabled?notebook:undefined} workspaceId={courseId} currentSeconds={seconds} learnerId={course?.learnerId??''} onQuestion={sequence=>{const line=linesRef.current.find(l=>l.sequence===sequence);if(line)commitMarkers(current=>toggleLineMarker(current,line,'question',crypto.randomUUID()));}}/>}/>:<LiveTranscriptPanel lines={lines} markers={markers} onToggle={star} status={liveStatus} notebook={notebookEnabled?notebook:undefined} workspaceId={courseId} currentSeconds={seconds} learnerId={course?.learnerId??''} onQuestion={sequence=>{const line=linesRef.current.find(l=>l.sequence===sequence);if(line)commitMarkers(current=>toggleLineMarker(current,line,'question',crypto.randomUUID()));}}/>}<div className="v2-class-actions"><Button variant="outline" disabled={!['recording', 'paused'].includes(recordState)} onClick={() => void mark('important')}><Star/>{uiText("标记重点")}</Button><Button variant="outline" disabled={!['recording', 'paused'].includes(recordState)} onClick={() => void mark('question')}><HelpCircle/>{uiText("这里没听懂")}</Button><Button variant="outline" disabled={busy || materials.length >= 9} onClick={() => camera.current?.click()}><Camera/>{busy ? uiText("正在保存…") : uiText("拍照")}</Button><input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={event => { void photo(event.target.files?.[0]); event.target.value = ''; }}/></div><p className="v2-class-notice" role="status">{notice && <><Check size={16}/>{notice}</>}</p>{markers.length > 0 && <div className="v2-class-markers"><h2>{uiText("这节课的标记")}<small>{markers.length}</small></h2>{markers.map(marker => <label key={marker.id}><span>{marker.type === 'important' ? <Star size={17}/> : <HelpCircle size={17}/>} {clockLabel(marker.seconds)}</span><Input aria-label={uiText("{v0} 秒的课堂标记", {v0: String(marker.seconds)})} value={marker.text} maxLength={200} onChange={event => commitMarkers(all => all.map(item => item.id === marker.id ? {...item, text: event.target.value} : item))}/></label>)}</div>}</section>}
  </main>;
}
