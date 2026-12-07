'use client';
import {useUiText} from '@/i18n/text';

import {useContinuity} from '@/features/continuity/use-continuity';
import {NextLearningStep} from '@/features/continuity/next-step';

import React, {useCallback, useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import {ChevronDown, FileText, Pause, Play, RotateCcw, RotateCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {LoadingState} from '@/components/ui/loading-state';
import {Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {reportCourseLearning} from '@/features/operations/client';
import {courseRequest} from './client';
import {CourseError} from './common';
import type {CourseArtifact, CourseJob, CourseSource} from './model';

const time = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;

type Props = {
  courseId: string;
  learnerId: string;
  audio: CourseArtifact;
  job?: CourseJob;
  onRetry: (id: string) => void;
  onSource: (source: CourseSource) => void;
};

export function AudioPlayer({courseId, learnerId, audio, job, onRetry, onSource}: Props) {
 const uiText = useUiText();

  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [ended, setEnded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState('1');
  const [reload, setReload] = useState(0);
  const player = useRef<HTMLAudioElement>(null);
  const lastSaved = useRef(0);
  const key = `sushua.audio.v2:${learnerId}:${audio.id}`;
  const sourceId = (audio.body.sourceVersionIds as string[] | undefined)?.[0];
  const sources = audio.body.sources as CourseSource[] ?? [];
  const target={kind:'audio' as const,workspaceId:courseId,audioId:audio.id,...(sourceId?{documentVersionId:sourceId}:{})};
  const continuity=useContinuity(learnerId,target);
  const {update:saveAudioPosition}=continuity;
  useEffect(()=>{const seconds=continuity.restored?.entry?.cursor.seconds;if(seconds!==undefined&&player.current?.readyState&&player.current.paused){player.current.currentTime=Math.min(seconds,player.current.duration||seconds);setPosition(player.current.currentTime);}},[continuity.restored]);
  const failed = !!audio.body.audioError || job?.state === 'failed';
  const cancelled = job?.state === 'cancelled';
  const title = audio.title.replace(/\s*[·・]\s*听重点$/, '');

  useEffect(() => {
    let active = true;
    if (!audio.body.audioKey) return;
    setError('');
    void courseRequest<{url: string}>(courseId, `media?id=${audio.id}`)
      .then(r => { if (active) setUrl(r.url); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [courseId, audio.id, audio.body.audioKey, reload]);

  const persist = useCallback(() => {
    if (!player.current) return;
    saveAudioPosition({seconds:player.current.currentTime},player.current.ended?'complete':'active');
    try { localStorage.setItem(key, JSON.stringify({position: player.current.currentTime, ended: player.current.ended})); } catch {}
  }, [key,saveAudioPosition]);
  useEffect(() => {
    const save = () => persist();
    window.addEventListener('pagehide', save);
    return () => { save(); window.removeEventListener('pagehide', save); };
  }, [persist]);
  useEffect(() => { if (failed) reportCourseLearning('audio_generation_failed', 'failed', audio.id); }, [failed, audio.id]);

  function seek(value: number) {
    if (!player.current || !duration) return;
    player.current.currentTime = Math.max(0, Math.min(value, duration));
    setPosition(player.current.currentTime);
    setEnded(player.current.ended);
    persist();
  }
  function togglePlayback() {
    if (!player.current) return;
    if (!player.current.paused) { player.current.pause(); return; }
    void player.current.play().catch(() => setError('暂时无法播放，请重新加载音频。'));
  }

  return <article className="v2-listening-card" id={`audio-${audio.id}`}>
    <header>
      <h3>{title}</h3>
      {(audio.body.coverage as {excerpt?: boolean})?.excerpt && <p className="v2-listening-meta">{uiText("本次为重点节选，未涵盖全部内容")}</p>}
    </header>
    <CourseError message={uiText.error(error)}/>
    {error && <Button variant="outline" onClick={() => { setUrl(''); setDuration(0); setPlaying(false); setReload(n => n + 1); }}>{uiText("重新加载音频")}</Button>}
    {url ? <div className="v2-listening-player">
      <audio ref={player} preload="metadata" src={url} aria-label={audio.title}
        onLoadedMetadata={() => {
          if (!player.current) return;
          const total = Number.isFinite(player.current.duration) ? player.current.duration : 0;
          setDuration(total);
          player.current.playbackRate = Number(rate);
          try {
            const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
            if (saved) {
              const pos = Number(continuity.restored?.entry?.cursor.seconds??saved.position);
              player.current.currentTime = Number.isFinite(pos) ? Math.max(0, Math.min(pos, total)) : 0;
              setPosition(player.current.currentTime);
              setEnded(!!saved.ended);
            }
          } catch {}
        }}
        onTimeUpdate={() => {
          const p = player.current?.currentTime ?? 0;
          setPosition(p);
          if (Math.abs(p - lastSaved.current) >= 5) { persist(); lastSaved.current = p; }
        }}
        onPause={() => { setPlaying(false); persist(); }}
        onPlay={() => { setPlaying(true); setEnded(false); }}
        onEnded={() => { setPlaying(false); setEnded(true); persist(); }}
        onError={() => { setPlaying(false); setError('音频暂时无法播放，请重新加载。'); reportCourseLearning('audio_playback_failed', 'failed'); }}/>
      <input className="v2-listening-seek" type="range" min="0" max={duration || 1} step="0.1" value={position} disabled={!duration || !!error}
        style={{'--listening-progress': `${duration ? position / duration * 100 : 0}%`} as React.CSSProperties}
        aria-label={uiText("收听进度")} aria-valuetext={`${time(position)}，共 ${time(duration)}`} onChange={e => seek(Number(e.target.value))}/>
      <div className="v2-listening-time"><span>{time(position)}{ended && uiText(" · 已听完")}</span><span>{duration ? time(duration) : error ? uiText("读取失败") : uiText("读取时长…")}</span></div>
      <div className="v2-listening-controls">
        <Button variant="ghost" size="icon" aria-label={uiText("后退 15 秒")} disabled={!duration || !!error} onClick={() => seek(position - 15)}><RotateCcw/><span>15</span></Button>
        <Button className="v2-listening-play" size="icon" aria-label={playing ? uiText("暂停收听") : position > 0 && !ended ? uiText("继续收听") : uiText("播放重点")} disabled={!duration || !!error} onClick={togglePlayback}>
          {playing ? <Pause/> : <Play/>}
        </Button>
        <Button variant="ghost" size="icon" aria-label={uiText("前进 15 秒")} disabled={!duration || !!error} onClick={() => seek(position + 15)}><RotateCw/><span>15</span></Button>
        <Select value={rate} onValueChange={value => { setRate(value); if (player.current) player.current.playbackRate = Number(value); }}>
          <SelectTrigger aria-label={uiText("播放速度")}><SelectValue/></SelectTrigger>
          <SelectContent><SelectGroup>{[.75, 1, 1.25, 1.5, 2].map(r => <SelectItem key={r} value={String(r)}>{r}×</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
    </div> : !error && <div className="v2-audio-status">
      {audio.body.audioKey ? <LoadingState label={uiText("正在加载音频")}/> : cancelled || failed ? <strong>{cancelled ? uiText("已停止生成") : uiText("语音尚未完成")}</strong> : <LoadingState ai label={uiText("正在合成音频")}/>}
      {failed && job && <Button variant="outline" onClick={() => onRetry(job.id)}>{uiText("重试合成音频")}</Button>}
    </div>}
    <details className="v2-audio-transcript">
      <summary>{uiText("文字稿与来源")}<ChevronDown aria-hidden="true"/></summary>
      <div className="v2-transcript">{String(audio.body.transcript ?? '')}</div>
      <div className="v2-audio-sources">{sources.map((source, i) => <Button key={source.id} variant="ghost" onClick={() => onSource(source)}>[{i + 1}] {source.title} · {source.startMs != null ? uiText("{v0} 秒", {v0: String(Math.floor(source.startMs / 1000))}) : uiText("第 {v0} 页", {v0: String(source.page)})}</Button>)}</div>
    </details>
    {sourceId && <footer className="v2-listening-links">
      <Button asChild variant="ghost"><Link href={`/courses/${courseId}?tab=notes&document=${sourceId}`}><FileText data-icon="inline-start"/>{uiText("查看笔记")}</Link></Button>
      <Button asChild variant={ended ? 'default' : 'ghost'}><Link href={`/courses/${courseId}?tab=practice&document=${sourceId}`}>{uiText("练习这份资料")}</Link></Button>
    </footer>}
  {ended&&<NextLearningStep exclude={target}/>}</article>;
}
