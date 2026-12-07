'use client';
import {useUiText} from '@/i18n/text';
import {localizedFetch as fetch} from '@/i18n/browser';
import {COURSE_LIMITS,DEFAULT_NOTE_SETTINGS,boundedLiveSlice,type NoteSettings} from './progressive-model';
import {sendProgressiveSlice,flushProgressiveSlices} from './slice-outbox';
import {createRecordingClock} from './recording-clock';
import {guardRecordingNavigation,protectRecording} from './recording-lifecycle';
import {attachLiveMicrophone, postLiveSlice} from './live-capture';
import {createLiveSession} from './live-session';
import {liveTranscriptPayload, type ClassContext, type ClassMarker, type LiveNote} from './live-notes';
import Link from 'next/link';
import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Mic, Pause, Play, Square, Upload} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {CourseError} from './common';
import {uploadWorkspaceFile} from '@/features/uploads/client';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {courseRequest, requestCourseJob} from './client';

export type {ClassMarker, ClassContext};
export type CourseRecorderHandle = {flush: () => Promise<{sequence: number; startSeconds: number; endSeconds: number} | null>};

type SavedRecording = {id: string; courseId: string; mime: string; chunks: Blob[]; seconds: number; created: number;progressive?:boolean;interrupted?:boolean};
type LiveController = ReturnType<typeof createLiveSession>;

async function db() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('sushua-recordings-v2', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('recordings', {keyPath: 'courseId'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function cache(courseId: string, value?: SavedRecording | null) {
  const database = await db();
  try {
    return await new Promise<SavedRecording | undefined>((resolve, reject) => {
      const tx = database.transaction('recordings', value === undefined ? 'readonly' : 'readwrite'), store = tx.objectStore('recordings');
      const request = value === undefined ? store.get(courseId) : value === null ? store.delete(courseId) : store.put(value);
      tx.oncomplete = () => resolve(value === undefined ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  } finally { database.close(); }
}

export const CourseRecorder = forwardRef<CourseRecorderHandle, {
  progressiveEnabled?:boolean;
  noteSettings?:NoteSettings;
  onSession?:(id:string)=>void;
  courseId: string;
  onSaved: () => void;
  classroom?: ClassContext;
  onTime?: (seconds: number) => void;
  onState?: (state: string) => void;
  onTranscript?: (notes: LiveNote[]) => void;
  onLiveStatus?: (message: string) => void;
  getClassroom?: () => ClassContext;
  startRequest?: number;
  onStartError?: (message: string) => void;
  onBusyChange?: (busy: boolean) => void;
  initialStream?: MediaStream;
  beforeUpload?:()=>Promise<void>;
}>(function CourseRecorder({progressiveEnabled=false,noteSettings=DEFAULT_NOTE_SETTINGS,onSession,courseId, onSaved, classroom, onTime, onState, onTranscript, onLiveStatus, getClassroom, startRequest = 0, onStartError, onBusyChange, initialStream,beforeUpload}, ref) {
  const uiText=useUiText();
  const sessionCallback=useRef(onSession);sessionCallback.current=onSession;
  const [state, setState] = useState<'idle' | 'recording' | 'paused' | 'stopped'>('idle');
  const [saved, setSaved] = useState<SavedRecording>();
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const [cloud, setCloud] = useState('');
  const [captureNotice,setCaptureNotice]=useState('');
  const protection=useRef<ReturnType<typeof protectRecording>|undefined>(undefined);
  const requested = useRef(0), mounted = useRef(true);
  const starting = useRef(false), uploading = useRef(false);
  const [cacheReady, setCacheReady] = useState(false);
  const clock = useRef(createRecordingClock());
  const callbacks = useRef({onTime, onState, onTranscript, onLiveStatus});
  callbacks.current = {onTime, onState, onTranscript, onLiveStatus};
  const classRef = useRef(classroom);
  classRef.current = classroom;
  const getClassroomRef = useRef(getClassroom);
  getClassroomRef.current = getClassroom;
  const beforeUploadRef=useRef(beforeUpload);beforeUploadRef.current=beforeUpload;
  const finishWrite=useRef<Promise<void>>(Promise.resolve());
  const finishRequested = useRef(false);
  const ending = useRef(false);
  const initialStreamRef = useRef(initialStream);
  initialStreamRef.current = initialStream;
  const recorder = useRef<MediaRecorder | null>(null), session = useRef<SavedRecording | undefined>(undefined), write = useRef(Promise.resolve()), secondsRef = useRef(0), sent = useRef(new Set<number>()), cloudWrite = useRef(Promise.resolve());
  const live = useRef<LiveController | null>(null);
  const mic = useRef<{stop: () => Promise<void>;resume?:()=>Promise<void>} | null>(null);
  const notesRef = useRef<LiveNote[]>([]);
  const endRef = useRef<() => Promise<void>>(async () => {});

  useImperativeHandle(ref, () => ({flush: () => live.current?.flush() ?? Promise.resolve(null)}), []);
  useEffect(() => {
    mounted.current = true;
    void cache(courseId).then(stored => {
      if (stored) {
        initialStreamRef.current?.getTracks().forEach(track => track.stop());
        session.current = stored;
        if(stored.progressive)sessionCallback.current?.(stored.id);
        setSaved(stored);
        if(stored.interrupted)setCaptureNotice('上次录音已中断，已恢复本机内容，可继续整理。');
        setSeconds(stored.seconds);
        secondsRef.current = stored.seconds;
        setState('stopped');
        callbacks.current.onTime?.(stored.seconds);
        callbacks.current.onState?.('stopped');
      }
    }).then(() => { if (mounted.current) setCacheReady(true); }).catch(() => {
      initialStreamRef.current?.getTracks().forEach(track => track.stop());
      setError('此浏览器无法保存录音片段，请换用支持本地存储的浏览器。');
    });
    return () => {
      mounted.current = false;
      protection.current?.dispose();
      const sessionLive = live.current;
      const microphone = mic.current;
      live.current = null;
      mic.current = null;
      void sessionLive?.finish();
      void microphone?.stop();
      if (recorder.current?.state !== 'inactive') recorder.current?.stop();
      recorder.current?.stream.getTracks().forEach(track => track.stop());
      initialStreamRef.current?.getTracks().forEach(track => track.stop());
    };
  }, [courseId]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const startRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!cacheReady || !startRequest || requested.current === startRequest) return;
    requested.current = startRequest;
    if (session.current?.chunks.length || state !== 'idle') return;
    void startRef.current();
  }, [cacheReady, startRequest, state]);
  useEffect(() => {
    if (state !== 'recording' && state !== 'paused') return;
    return guardRecordingNavigation(()=>protection.current?.checkpoint());
  }, [state]);
  useEffect(() => {
    if (state !== 'recording') return;
    const timer = setInterval(() => {
      secondsRef.current = clock.current.seconds();
      setSeconds(secondsRef.current);
      onTime?.(secondsRef.current);
      if (secondsRef.current >= (progressiveEnabled?COURSE_LIMITS.durationMs/1000:3600)) {
        setError(progressiveEnabled?'已达到单节 4 小时录音上限，片段仍已保存。':'已达到单次 1 小时录音上限，保存后可继续录制下一段。');
        void endRef.current();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [state, onTime,progressiveEnabled]);
  useEffect(() => {
    if (!saved?.chunks.length) return;
    const url = URL.createObjectURL(new Blob(saved.chunks, {type: saved.mime}));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [saved]);

  async function endRecording(requested=true) {
    if (ending.current) return;
    ending.current=true;finishRequested.current=requested;setBusy(true);
    const sessionLive=live.current,microphone=mic.current;live.current=null;mic.current=null;
    clock.current.pause();
    // Stop recording immediately; network flush must not extend the recorded timeline.
    finishWrite.current=(async()=>{try{await sessionLive?.finish();}catch{}await microphone?.stop().catch(()=>{});})();
    if(recorder.current&&recorder.current.state!=='inactive')recorder.current.stop();
    await finishWrite.current;if(mounted.current)setBusy(false);
  }
  endRef.current = endRecording;

  async function start() {
    if (starting.current || !cacheReady || session.current?.chunks.length || recorder.current && recorder.current.state !== 'inactive') return;
    starting.current = true;
    setBusy(true);
    setError('');
    let acquired: MediaStream | undefined;
    try {
      const learner=await ensureSiteAiConsent();if(!learner)return;
      sent.current.clear();
      finishRequested.current = false;
      ending.current = false;
      if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined') throw Error('此浏览器不支持录音，请上传音频文件。');
      const stream = initialStream ?? await navigator.mediaDevices.getUserMedia({audio: true});
      acquired = stream;
      if (!mounted.current) { stream.getTracks().forEach(track => track.stop()); return; }
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(item => MediaRecorder.isTypeSupported(item));
      const media = new MediaRecorder(stream, mime ? {mimeType: mime, audioBitsPerSecond: 32000} : undefined);
      recorder.current = media;
      const data: SavedRecording = {id: crypto.randomUUID(), courseId, mime: media.mimeType, chunks: [], seconds: 0, created: Date.now(),progressive:progressiveEnabled};
      const startKey=`sushua.recording-start:${learner}:${courseId}`;
      if(progressiveEnabled){
        const details=getClassroomRef.current?.()??classRef.current;
        const pending=JSON.parse(localStorage.getItem(startKey)??'null') as {id:string}|null;
        const input=pending??{id:data.id,title:details?.title??uiText('课堂录音'),kind:'classroom',settings:noteSettings,materialVersionIds:details?.materialVersionIds??[],...(details?.notebookId?{notebookId:details.notebookId}:{})};
        localStorage.setItem(startKey,JSON.stringify(input));data.id=input.id;
        await courseRequest(courseId,'sessions',input);sessionCallback.current?.(data.id);
      }
      session.current = data;
      secondsRef.current = 0;
      setSeconds(0);
      onTime?.(0);
      media.ondataavailable = event => {
        if (!event.data.size) return;
        data.chunks.push(event.data);
        const seq = data.chunks.length - 1;
        cloudWrite.current = cloudWrite.current.then(() => syncChunk(data, seq)).catch(() => { setCloud('暂未同步到云端，片段已保留在本机。'); });
        data.seconds = clock.current.seconds();
        write.current = write.current.then(() => cache(courseId, {...data, chunks: [...data.chunks]})).then(() => {}).catch(() => { setError('本地保存失败，请尽快停止录音并保存。'); });
      };
      media.onstop = () => {
        protection.current?.dispose();
        if(!finishRequested.current){data.interrupted=true;const current=live.current,tap=mic.current;live.current=null;mic.current=null;void current?.finish();void tap?.stop();if(mounted.current)setCaptureNotice('录音已中断，已录内容保留在本机，可继续整理。');}
        clock.current.pause();
        data.seconds = Math.min(clock.current.seconds(),progressiveEnabled?COURSE_LIMITS.durationMs/1000:3600);
        secondsRef.current = data.seconds;
        if (data.chunks.length) write.current = write.current.then(() => cache(courseId, {...data, chunks: [...data.chunks]})).then(() => {}).catch(() => { if (mounted.current) setError('本地保存失败，请保持页面打开并上传录音。'); });
        stream.getTracks().forEach(track => track.stop());
        if (!mounted.current) return;
        setSeconds(data.seconds);
        onTime?.(data.seconds);
        setSaved({...data, chunks: [...data.chunks]});
        setState('stopped');
        onState?.('stopped');
        if ((getClassroomRef.current || classRef.current) && finishRequested.current) void finishWrite.current.then(()=>upload());
      };
      media.onerror = () => { void endRecording(false); };
      media.start(5000);
      protection.current=protectRecording({recorder:media,stream,
        checkpoint:()=>{data.seconds=clock.current.seconds();write.current=write.current.then(()=>cache(courseId,{...data,chunks:[...data.chunks]})).then(()=>{}).catch(()=>{if(mounted.current)setError('本地保存失败，请保持页面打开并上传录音。');});},
        interrupt:()=>{if(media.state!=='recording')return;clock.current.pause();media.pause();void live.current?.pause();data.interrupted=true;if(mounted.current){setSeconds(clock.current.seconds());setState('paused');onState?.('paused');setCaptureNotice('收音暂时中断，麦克风恢复后会自动继续。');}},
        ended:()=>{void endRecording(false);},
        resume:resumeRecording,
        returned:()=>{if(mounted.current)setSeconds(clock.current.seconds());if(media.state==='recording')void mic.current?.resume?.().catch(()=>callbacks.current.onLiveStatus?.('实时记录尚未恢复，请重新开启；本机录音继续保存。'));},
      });
      if(progressiveEnabled)localStorage.removeItem(startKey);
      clock.current.start();
      setCloud('');
      setCaptureNotice('');
      setSaved(undefined);
      setState('recording');
      onState?.('recording');
      trackLearningEvent('recording_started',data.id);
      notesRef.current = [];
      callbacks.current.onTranscript?.([]);
      const current = createLiveSession({
        clock: () => progressiveEnabled?clock.current.milliseconds()/1000:clock.current.seconds(),
        post: async(wav, sequence,range) => {try{if(progressiveEnabled&&range){const slice=boundedLiveSlice(wav,Math.round(range.startSeconds*1000),Math.round(range.endSeconds*1000));if(slice)await sendProgressiveSlice(courseId,data.id,slice.wav,sequence,slice.startMs,slice.endMs);return '';}return await postLiveSlice(courseId,data.id,wav,sequence);}catch(error){const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';if(['energy_insufficient','energy_confirmation_required','account_banned','authentication_required'].includes(code)){live.current=null;const tap=mic.current;mic.current=null;void tap?.stop();callbacks.current.onLiveStatus?.((error as Error).message+' 本机录音继续保存。');}throw error;}},
        onChange: notes => { notesRef.current = notes; if (mounted.current) callbacks.current.onTranscript?.(notes); },
      });
      live.current = current;
      if (typeof AudioContext !== 'undefined') {
        void attachLiveMicrophone(stream, pcm => { if (live.current === current) current.push(pcm); }).then(handle => {
          if (live.current !== current) { void handle.stop(); return; }
          mic.current = handle;
        }).catch(() => { if (live.current === current && mounted.current) callbacks.current.onLiveStatus?.('实时转写暂时不可用，结束后仍会整理。'); });
      }
    } catch (cause) {
      acquired?.getTracks().forEach(track => track.stop());
      const message = (cause as Error).name === 'NotAllowedError' ? '麦克风权限被拒绝。请允许麦克风，或上传音频。' : (cause as Error).message;
      setError(message);
      onStartError?.(message);
    } finally { starting.current = false; setBusy(false); }
  }
  startRef.current = start;

  async function syncChunk(data: SavedRecording, sequence: number) {
    if (sent.current.has(sequence)) return;
    const response = await fetch(`/api/v1/workspaces/${courseId}/course/recording-chunks?session=${data.id}`, {method: 'POST', credentials: 'same-origin', headers: {'content-type': data.mime.split(';')[0], 'x-recording-sequence': String(sequence)}, body: data.chunks[sequence], signal: AbortSignal.timeout(20000)});
    if (!response.ok) throw Error('片段同步未完成');
    sent.current.add(sequence);
    setCloud('录音片段已同步');
  }
  async function upload() {
    const data = session.current;
    if (!data?.chunks.length || uploading.current) return;
    uploading.current = true;
    setBusy(true);
    setError('');
    try {
      await finishWrite.current;
      await beforeUploadRef.current?.();
      await write.current;
      await cloudWrite.current;
      for (let index = 0; index < data.chunks.length; index++) await syncChunk(data, index);
      if (!await ensureSiteAiConsent()) return;
      if(data.progressive){await flushProgressiveSlices(courseId,data.id);const details=getClassroomRef.current?.()??classRef.current;await courseRequest(courseId,`sessions/${data.id}`,{action:'finish',durationMs:Math.ceil(data.seconds*1000),marks:details?.marks??[],materialVersionIds:details?.materialVersionIds??[]});await cache(courseId,null);setSaved(undefined);session.current=undefined;setState('idle');onState?.('idle');trackLearningEvent('recording_saved',data.id);onSaved();return;}
      const ext = data.mime.includes('mp4') ? 'm4a' : 'webm';
      const details = getClassroomRef.current?.() ?? classRef.current;
      const title = details?.title ?? classRef.current?.title ?? uiText('课堂录音 {v0}',{v0:new Date(data.created).toLocaleString(uiText.locale)});
      const result = await uploadWorkspaceFile({workspaceId: courseId, file: new File(data.chunks, title + '.' + ext, {type: data.mime.split(';')[0], lastModified: data.created}), key: data.id, mode: 'study_material', audioTranscriptionConsent: true});
      const recording = await courseRequest<{id: string}>(courseId, 'artifacts', {kind: 'recording', title, creationKey: data.id, body: {documentVersionId: result.documentVersionId, durationSeconds: data.seconds, recordingKey: data.id, ...(details?.notebookId?{notebookId:details.notebookId}:{}), marks: details?.marks ?? [], materialVersionIds: details?.materialVersionIds ?? [], liveTranscript: details?.liveTranscript ?? liveTranscriptPayload(notesRef.current, details?.marks ?? [])}});
      await requestCourseJob(courseId, 'recording', {recordingId: recording.id}, 'class-finish:' + data.id);
      await cache(courseId, null);
      setSaved(undefined);
      session.current = undefined;
      setState('idle');
      onState?.('idle');
      setSeconds(0);
      trackLearningEvent('recording_saved',data.id);
      onSaved();
    } catch (cause) { setError((cause as Error).message); } finally { uploading.current = false; setBusy(false); }
  }
  function resumeRecording() {
    if(!mounted.current||ending.current||finishRequested.current||!protection.current?.canResume())return;
    try{recorder.current!.resume();}
    catch{setCaptureNotice('麦克风尚未恢复，请点击继续录音。');return;}
    if(session.current)session.current.interrupted=false;
    setCaptureNotice('');clock.current.resume();live.current?.resume();setState('recording');callbacks.current.onState?.('recording');
  }
  async function togglePause() {
    if (state === 'recording') {
      protection.current?.cancelAutoResume();
      clock.current.pause();
      recorder.current?.pause();
      recorder.current?.requestData();
      setState('paused');
      onState?.('paused');
      await live.current?.pause();
      return;
    }
    if(!protection.current?.canResume()){setCaptureNotice('麦克风尚未恢复，请回到此页面并检查麦克风权限。');return;}
    resumeRecording();
    protection.current?.check();
  }
  return <section className="v2-recorder"><CourseError message={error}/>{error && <Link className="v2-text-link" href={`/courses/${courseId}?tab=materials&import=1`}>{uiText("上传音频文件")}</Link>}<Mic size={36}/><h3>{busy ? uiText('正在准备或保存录音') : state === 'recording' ? uiText('录音中') : state === 'paused' ? (session.current?.interrupted?uiText('收音已中断'):uiText('录音已暂停')) : saved ? uiText('已保存的录音') : uiText('准备录音')}</h3><output className="v2-recording-time">{Math.floor(seconds / 60).toString().padStart(2, '0')}:{(seconds % 60).toString().padStart(2, '0')}</output><p role="status">{captureNotice || cloud ? uiText(captureNotice || cloud) : (saved?uiText('已恢复此设备保存的录音，可继续整理。'):uiText('录音保存在此设备。'))}{(state === 'recording' || state === 'paused') && uiText('请保持页面打开，锁屏可能中断。')}</p><div className="v2-actions">{state === 'idle' && <Button disabled={busy || !cacheReady} onClick={() => void start()}><Mic/>{busy ? uiText('正在准备…') : uiText('开始录音')}</Button>}{(state === 'recording' || state === 'paused') && <><Button variant="outline" onClick={() => void togglePause()}>{state === 'recording' ? <Pause/> : <Play/>}{state === 'recording' ? uiText('暂停') : uiText('继续录音')}</Button><Button onClick={() => void endRecording()}><Square/>{classroom ? uiText('结束并整理') : uiText('结束录音')}</Button></>}{saved && state === 'stopped' && <><Button disabled={busy} onClick={() => void upload()}><Upload/>{busy ? uiText('正在保存…') : uiText('整理本节课')}</Button><Button variant="outline" disabled={busy} onClick={() => { if (confirm(uiText('确定删除此浏览器中尚未上传的录音？'))) void cache(courseId, null).then(() => { session.current = undefined; setSaved(undefined); setState('idle'); onState?.('idle'); }); }}>{uiText("删除本地录音")}</Button></>}</div>{preview && state === 'stopped' && <audio controls src={preview} aria-label={uiText("录音回听")}/>}</section>;
});
