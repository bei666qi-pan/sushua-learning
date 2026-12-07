'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {BookOpen} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {AiActivity} from '@/components/ui/ai-activity';
import {WaitingRunner} from '../uploads/waiting-runner';
import {timeLabel,type SessionView} from './progressive-model';
import {TranscriptPreview} from './transcript-preview-view';

/** The game survives incoming notes; entering the reader is explicit once play starts. */
export function SessionPreparation({view,error,onStart,onRead}:{view:SessionView;error?:string;onStart:()=>void;onRead:()=>void}){
 const uiText = useUiText();

 const readyCount=view.sections.filter(section=>section.note).length;
 const processing=['active','finishing'].includes(view.session.state);
 const processedThrough=view.transcript.filter(line=>!line.state||line.state==='ready').reduce((end,line)=>Math.max(end,line.endMs),0);
 const progress=[processedThrough>0?uiText('原文已更新至 {v0}',{v0:timeLabel(processedThrough)}):'',view.preparedThroughMs>0?uiText('笔记已整理至 {v0}',{v0:timeLabel(view.preparedThroughMs)}):''].filter(Boolean).join(' · ');
 const message=readyCount?uiText('已有 {v0} 节笔记可阅读',{v0:readyCount}):view.session.kind==='classroom'?uiText('正在整理课堂笔记'):uiText('正在整理学习笔记');
 return <section className="course-preparation" aria-label={uiText("笔记整理进度")}><TranscriptPreview slices={view.transcriptPreviews} classroom={view.session.kind==='classroom'}/><WaitingRunner filename={view.session.title} message={message} state={readyCount?(processing?'partial':'complete'):'processing'} readyCount={readyCount} onStart={onStart} onExpand={onStart} playLabel="小团子跳一跳" footer={null} statusContent={elapsed=><AiActivity variant={readyCount?'inline':'content'} state={error?'reconnecting':processing?'running':'complete'} label={error?uiText("正在重新连接"):message} detail={progress||undefined} facts={!readyCount?<span aria-hidden="true">{elapsed}</span>:undefined} skeleton={!readyCount&&!error} actions={readyCount?<Button onClick={onRead}><BookOpen data-icon="inline-start"/>{uiText("阅读笔记")}</Button>:undefined}/>}/></section>;
}
