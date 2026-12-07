'use client';

import React from 'react';
import {Download, LoaderCircle, Mic, Pause, Play, Square, UploadCloud} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useUiText} from '@/i18n/text';
import {timeLabel} from './progressive-model';

export type ClassroomRecordingPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'interrupted' | 'stopped' | 'syncing';

export function ClassroomRecordingPanel({phase, time, level, notice, resumable, saveFailed, onPause, onStop, onResume, onSync, onDownload}: {
  phase: ClassroomRecordingPhase; time: number; level: number; notice: string; resumable: boolean; saveFailed: boolean;
  onPause: () => void; onStop: () => void; onResume: () => void; onSync: () => void; onDownload: () => void;
}) {
  const uiText = useUiText();
  const capturing = ['recording', 'paused', 'interrupted'].includes(phase);
  const interrupted = phase === 'interrupted' || phase === 'stopped' && resumable;
  const canResume = phase === 'paused' || phase === 'interrupted' || phase === 'stopped' && resumable;
  const canDownload = phase !== 'starting' && (!capturing || saveFailed);
  const captions = {
    idle: uiText('录音已存本机'), starting: uiText('正在打开麦克风…'), recording: uiText('录音中'), paused: uiText('录音已暂停'),
    interrupted: uiText('收音已中断'), stopped: saveFailed ? uiText('录音待保存') : interrupted ? uiText('收音已中断') : uiText('录音已存本机'), syncing: uiText('正在同步录音'),
  };
  const feedback = notice ? uiText.error(notice) : '';
  return <section className="classroom-recorder-panel" data-phase={phase} aria-label={uiText('课堂录音')}>
    <header className="classroom-recorder-heading">
      <div className="classroom-recorder-state">
        <span className="classroom-recorder-icon" aria-hidden="true">{phase === 'syncing' ? <UploadCloud/> : <Mic/>}</span>
        <div className="classroom-recorder-copy">
          <h3 role="status" aria-live="polite" aria-atomic="true" key={`state:${captions[phase]}`}>{captions[phase]}</h3>
          {feedback && feedback !== captions[phase] && <p className="classroom-recorder-feedback" data-warning={saveFailed} role="status" key={`notice:${notice}`}>{feedback}</p>}
          {phase === 'recording' && !saveFailed && <p className="classroom-recording-hint">{uiText('请保持页面打开，切后台或锁屏可能中断收音。')}</p>}
        </div>
      </div>
      <output className="classroom-recorder-time" aria-live="off" aria-label={uiText('录音时长')}>{timeLabel(time)}</output>
    </header>
    <div className="classroom-recorder-level" data-active={phase === 'recording'} aria-hidden={phase !== 'recording'} aria-label={uiText('收音强度')}>
      <span style={{transform: `scaleX(${phase === 'recording' ? Math.max(0, Math.min(100, level)) / 100 : 0})`}}/>
    </div>
    <div className="classroom-recorder-actions">
      {canResume && <Button onClick={phase === 'stopped' ? onResume : onPause}><Play/>{uiText('继续录音')}</Button>}
      <Button variant={canResume ? 'outline' : 'default'} className="classroom-recorder-primary" data-syncing={phase === 'syncing'} disabled={phase === 'starting' || phase === 'syncing'} onClick={capturing ? onStop : onSync}>
        {phase === 'syncing' ? <LoaderCircle className="classroom-sync-spinner"/> : capturing ? <Square/> : <UploadCloud/>}
        {phase === 'starting' ? uiText('正在打开麦克风…') : phase === 'syncing' ? uiText('正在同步…') : capturing ? uiText('结束并整理') : uiText('同步并整理')}
      </Button>
      {phase === 'recording' && <Button variant="outline" onClick={onPause}><Pause/>{uiText('暂停')}</Button>}
      {canDownload && <Button className="classroom-recorder-download" variant="ghost" disabled={capturing} onClick={onDownload}><Download/>{uiText('下载录音')}</Button>}
    </div>
  </section>;
}
