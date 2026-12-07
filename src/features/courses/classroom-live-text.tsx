'use client';

import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Collapsible} from 'radix-ui';
import dynamic from 'next/dynamic';
import {ArrowDown, ChevronDown} from 'lucide-react';
import {useUiText} from '@/i18n/text';
import {AiActivity} from '@/components/ui/ai-activity';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {timeLabel} from './progressive-model';
import {classroomTranscriptText} from '@/features/audio/asr-text';
import {groupTranscriptLines, transcriptParagraphs, type TranscriptGroup, type TranscriptTopic} from './live-topic-model';
import {SourceOrganizationToolbar} from './source-organization-toolbar';
import type {TranscriptRangeEdit} from './transcript-organization-contract';
import {transcriptReadingProjection} from './transcript-reading-projection';
import {learningIssueMessage} from '@/features/ai/learning-issue';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
const OrganizedTranscript=dynamic(()=>import('./note-document').then(module=>module.NoteDocument));
export type ClassroomTranscriptOrganization={ranges:TranscriptRangeEdit[];busy:boolean;onOrganize:(range:{startMs:number;endMs:number})=>void};

export type ClassroomTranscriptLine = {sequence: number; startMs: number; endMs?: number; text: string; state?: string};
const noTopics: TranscriptTopic[] = [];

export const ClassroomTranscript = React.memo(function ClassroomTranscript({lines,topics=noTopics,enabled,paused=false,failed=false,selecting=false,organization,controls,sectionActions,managing=false,manualRevision,showStatus=true}:{
  lines: ClassroomTranscriptLine[]; topics?: TranscriptTopic[]; enabled: boolean; paused?: boolean; failed?: boolean; selecting?: boolean;organization?:ClassroomTranscriptOrganization;
  controls?:React.ReactNode;sectionActions?:(group:TranscriptGroup<ClassroomTranscriptLine>)=>React.ReactNode;managing?:boolean;manualRevision?:number;showStatus?:boolean;
}) {
  const uiText = useUiText();
  const [displayedTopics,setDisplayedTopics] = useState(topics);
  const [heldCurrent,setHeldCurrent] = useState<string>();
  const [opened,setOpened] = useState<Record<string,boolean>>({});
  const [held,setHeld]=useState<Record<string,boolean>>({}),[follow,setFollow]=useState(0);
  const readingHeld=Object.values(held).some(Boolean);
  const adoptedRevision=useRef(manualRevision);
  useEffect(()=>{if(adoptedRevision.current!==manualRevision){adoptedRevision.current=manualRevision;setHeld({});setDisplayedTopics(topics);}},[manualRevision,topics]);
  useEffect(() => {if (!selecting&&!managing&&!readingHeld) setDisplayedTopics(topics);}, [topics,selecting,managing,readingHeld]);
  const visible = useMemo(() => lines.flatMap(line => {
    const text = classroomTranscriptText(line.text,line.state==='streaming');
    if (!text && (line.state==='ready' || line.text.trim() && line.state!=='failed')) return [];
    return [{...line,text}];
  }), [lines]);
  const groups = useMemo(() => groupTranscriptLines(visible,displayedTopics), [visible,displayedTopics]);
  const current = groups.at(-1)?.id;
  useEffect(() => {setHeldCurrent(previous=>selecting?previous??current:undefined);}, [selecting,current]);
  const pending = visible.some(line => line.state==='streaming' || !line.text && line.state!=='failed');
  const status = uiText(pending?'正在转写':!enabled?'已关闭':paused?'已暂停':'等待语音');
  function followLatest(){
    setHeld({});setDisplayedTopics(topics);
    const latestId=topics.at(-1)?.id??current;
    if(latestId)setOpened(previous=>{const next={...previous};delete next[latestId];return next;});
    setFollow(value=>value+1);
  }
  return <section className="classroom-live-text" aria-label={uiText('实时转写')}>
    <header className="classroom-transcript-head">
      <h2 className="sr-only">{uiText('实时转写')}</h2>
      {readingHeld&&<Button variant="ghost" size="sm" onClick={followLatest}><ArrowDown/>{uiText('回到最新')}</Button>}
      {showStatus&&<div className="classroom-transcript-status" data-pending={pending}>{pending?<AiActivity label={status}/>:<span role="status">{status}</span>}</div>}
      {controls}
    </header>
    {failed&&<p className="classroom-transcript-notice" role="status">{uiText('部分内容暂未转写，录音会保留，结束后补齐。')}</p>}
    <div className="classroom-transcript-sections">
      {groups.map(group => <TranscriptSection key={group.id} group={group} current={group.id===current} selecting={selecting}
        organization={organization} organizable={group.id!==current||paused||!enabled}
        actions={sectionActions?.(group)} follow={follow} onLatest={followLatest} onReadingChange={value=>setHeld(previous=>previous[group.id]===value?previous:{...previous,[group.id]:value})}
        open={opened[group.id]??(group.id===current||group.id===heldCurrent)}
        onOpenChange={open=>{setOpened(previous=>({...previous,[group.id]:open}));setHeld(previous=>({...previous,[group.id]:open&&group.id!==current}));}}/>)}
      {!visible.length&&<p className="classroom-transcript-empty">{!enabled?uiText('已生成的文字会保留。'):paused?uiText('继续录音后，文字会显示在这里。'):uiText('开始说话后，文字会显示在这里。')}</p>}
    </div>
  </section>;
});

function TranscriptSection({group,current,selecting,open,onOpenChange,organization,organizable,actions,follow,onReadingChange,onLatest}:{
  group: TranscriptGroup<ClassroomTranscriptLine>; current: boolean; selecting: boolean; open: boolean; onOpenChange:(open:boolean)=>void;organization?:ClassroomTranscriptOrganization;organizable:boolean;
  actions?:React.ReactNode;follow:number;onReadingChange:(held:boolean)=>void;onLatest:()=>void;
}) {
  const uiText = useUiText();
  const viewport = useRef<HTMLDivElement>(null), nearBottom = useRef(true), position = useRef(0);
  const [hasNew,setHasNew] = useState(false);
  const [original,setOriginal]=useState(false);
  const [retainedOpen,setRetainedOpen]=useState(false);
  const edits=(organization?.ranges??[]).filter(edit=>edit.startMs>=group.startMs&&edit.endMs<=group.endMs&&edit.current);
  const crossing=(organization?.ranges??[]).filter(edit=>edit.current&&edit.state==='applied'&&edit.content&&edit.startMs<group.endMs&&edit.endMs>group.startMs&&(edit.startMs<group.startMs||edit.endMs>group.endMs));
  const edit=edits.find(edit=>edit.state==='failed');
  const organized=edits.some(edit=>edit.state==='applied'&&edit.content);
  const running=edits.some(edit=>['queued','generating'].includes(edit.state));
  const blocks=transcriptReadingProjection(group.lines,original?[]:edits);
  function latest() {
    if (viewport.current) viewport.current.scrollTop=viewport.current.scrollHeight;
    nearBottom.current=true; setHasNew(false);
  }
  useEffect(()=>{if(follow&&current){latest();viewport.current?.scrollIntoView({block:'nearest'});}},[follow,current]);
  useLayoutEffect(()=>{
    if (!open||!viewport.current) return;
    viewport.current.scrollTop=position.current;
  },[open]);
  useLayoutEffect(()=>{
    if (!open||!current) return;
    if (nearBottom.current&&!selecting) latest();
    else setHasNew(true);
  },[group.lines,current,open,selecting]);
  useEffect(()=>{
    const element=viewport.current;
    if(!element||!current||!open||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(()=>{if(nearBottom.current&&!selecting)element.scrollTop=element.scrollHeight;});
    observer.observe(element);
    return()=>observer.disconnect();
  },[current,open,selecting]);
  return <Collapsible.Root open={open} onOpenChange={onOpenChange} className="classroom-transcript-section" data-current={current}>
    <div className="classroom-transcript-section-heading"><h3><Collapsible.Trigger className="classroom-transcript-section-trigger">
      {group.title?<span>{group.title}</span>:<span className="sr-only">{uiText('课堂片段')}</span>}
      <time>{timeLabel(group.startMs)}{group.endMs>group.startMs&&`–${timeLabel(group.endMs)}`}</time>
      <ChevronDown size={16} aria-hidden="true"/>
    </Collapsible.Trigger></h3>{actions}</div>
    <Collapsible.Content>
      {organizable&&organization&&<SourceOrganizationToolbar compact hasOrganized={organized} original={original} onOriginalChange={setOriginal}
        disabled={organization.busy||group.lines.some(line=>line.state!=='ready')} activity={running?'running':undefined}
        onOrganize={()=>{setOriginal(false);organization.onOrganize({startMs:group.startMs,endMs:group.endMs});}}/>}
      {edit?.state==='failed'&&learningIssueMessage(edit.error??'')&&<p className="classroom-transcript-notice" role="status">{uiText.error(learningIssueMessage(edit.error??''))}</p>}
      {!!crossing.length&&<Button size="sm" variant="ghost" onClick={()=>setRetainedOpen(true)}>{uiText('查看已有整理稿')}</Button>}
      <div className="classroom-transcript-viewport" ref={viewport} tabIndex={0} role="region" aria-label={group.title||uiText('课堂片段')}
        onScroll={()=>{const element=viewport.current;if(element){position.current=element.scrollTop;nearBottom.current=element.scrollHeight-element.scrollTop-element.clientHeight<48;if(nearBottom.current)setHasNew(false);onReadingChange(!nearBottom.current||!current);}}}>
        <div className="classroom-transcript-lines">
          {blocks.map(block=>block.kind==='organized'?<div key={block.edit.id} data-classroom-source="organized" data-source-id={block.edit.id} data-source-ready="true" data-source-index="0"><OrganizedTranscript content={block.edit.content!} sourceControl={false} showOutline={false}/></div>:<TranscriptParagraphs key={block.lines[0].sequence} lines={block.lines}/>)}
        </div>
      </div>
      {current&&hasNew&&<div className="classroom-transcript-follow"><Button size="sm" variant="secondary" onClick={onLatest}><ArrowDown aria-hidden="true"/>{uiText('回到最新')}</Button></div>}
    </Collapsible.Content>
    <Dialog open={retainedOpen} onOpenChange={setRetainedOpen}><DialogContent className="transcript-organization-dialog"><DialogHeader><DialogTitle>{uiText('已有整理稿')}</DialogTitle><DialogDescription className="sr-only">{uiText('查看调整分界前保存的整理稿。')}</DialogDescription></DialogHeader>{crossing.map(range=><section key={range.id}><time>{timeLabel(range.startMs)}–{timeLabel(range.endMs)}</time><OrganizedTranscript content={range.content!} sourceControl={false} showOutline={false}/></section>)}</DialogContent></Dialog>
  </Collapsible.Root>;
}

function TranscriptParagraphs({lines}:{lines:ClassroomTranscriptLine[]}){
 const uiText=useUiText();
 return <>{transcriptParagraphs(lines).map(paragraph=>{
  const first=paragraph[0];
  if(!first.text)return first.state==='failed'?<p className="classroom-transcript-unavailable" key={first.sequence}>{uiText('这段尚未转写')}</p>:
   <div className="classroom-transcript-placeholder" key={first.sequence} aria-label={uiText('正在转写')} aria-busy="true"><Skeleton className="animate-none h-2.5 w-full max-w-lg"/><Skeleton className="animate-none h-2.5 w-2/3 max-w-xs"/></div>;
  return <p key={first.sequence}>{paragraph.map((line,index)=><React.Fragment key={line.sequence}>
   {index>0&&' '}<span className="classroom-transcript-line" data-classroom-source="transcript" data-source-ready={line.state==='ready'} data-source-index={line.sequence} aria-busy={line.state==='streaming'}>{line.text}</span>
  </React.Fragment>)}</p>;
 })}</>;
}
