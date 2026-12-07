'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { Mic, Pause } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NavigationLink } from '@/components/study/navigation-link';
import { useUiText } from '@/i18n/text';
import { canContinueRecording } from './classroom-model';
import { timeLabel } from './progressive-model';
import { useClassroomRecording } from './classroom-recording-session';

export function ClassroomRecordingDock() {
  const session = useClassroomRecording(),
    path = usePathname(),
    uiText = useUiText();
  if (!session || path === '/classroom') return null;
  const current = session.draft;
  const draft =
    current && canContinueRecording(current) ? current : session.recoveries.find(canContinueRecording);
  if (!draft) return null;
  const active = current?.id === draft.id;
  const recording = active && session.phase === 'recording';
  const paused = draft.captureIntent === 'paused';
  return (
    <aside className="classroom-recording-dock" aria-label={uiText('课堂录音')} data-recording={recording}>
      <span className="classroom-dock-icon" aria-hidden="true">
        {paused ? <Pause size={18} /> : <Mic size={18} />}
      </span>
      <div className="classroom-dock-content">
        <span>{uiText(recording ? '录音中' : paused ? '录音已暂停' : '收音已中断')}</span>
        <small title={draft.title}>{draft.title}</small>
      </div>
      <output aria-label={uiText('录音时长')}>{timeLabel(active ? session.time : draft.durationMs)}</output>
      <Button size="sm" asChild>
        <NavigationLink href={`/classroom?recover=${draft.id}`}>{uiText('返回课堂')}</NavigationLink>
      </Button>
    </aside>
  );
}
