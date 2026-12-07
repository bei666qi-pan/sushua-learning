'use client';
import {useUiText} from '@/i18n/text';
import {useLanguage} from '@/i18n/client';
import {isLocale,outputLocale} from '@/i18n/locale';


import React, {useEffect, useState} from 'react';
import Link from 'next/link';
import {Headphones} from 'lucide-react';
import {RadioGroup} from 'radix-ui';
import {Button} from '@/components/ui/button';
import {Field, FieldGroup, FieldLabel, FieldLegend, FieldSet} from '@/components/ui/field';
import {AiActivity,AiButtonLabel} from '@/components/ui/ai-activity';
import {Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {useRequestedGeneration} from '../generation/use-requested-generation';
import {reportCourseLearning} from '@/features/operations/client';
import {AudioPlayer} from './audio-player';
import {requestCourseJob, courseRequest} from './client';
import {CourseError} from './common';
import type {CourseArtifact, CourseDocument, CourseJob, CourseSource} from './model';

type Props = {
  startRequested?:boolean;
  focusAudioId?:string;
  courseId: string;
  learnerId: string;
  audios: CourseArtifact[];
  onStarted: () => void;
  documents: CourseDocument[];
  jobs: CourseJob[];
  documentVersionId?: string;
  onSource: (source: CourseSource) => void;
};

function ListeningChoices({label, value, onChange, options, disabled}: {
  disabled?: boolean;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string, string?][];
}) {
  const uiText=useUiText();
  return <FieldSet className="v2-listening-choice" data-detailed={options.some(option => option[2])}>
    <FieldLegend variant="label">{label}</FieldLegend>
    <RadioGroup.Root className="v2-listening-options" aria-label={label} orientation="horizontal" disabled={disabled} value={value} onValueChange={onChange}>
      {options.map(([optionValue, title, detail]) => <RadioGroup.Item key={optionValue} value={optionValue} className="v2-listening-option">
        <span className="v2-listening-radio" aria-hidden="true"><RadioGroup.Indicator/></span>
        <span><strong>{uiText(title)}</strong>{detail && <small>{uiText(detail)}</small>}</span>
      </RadioGroup.Item>)}
    </RadioGroup.Root>
  </FieldSet>;
}

export function CourseAudio({startRequested=false,focusAudioId,courseId, learnerId, audios, onStarted, documents, jobs, documentVersionId, onSource}: Props) {
 const uiText = useUiText();
 const {preferences}=useLanguage();
 const contentLocale=outputLocale(preferences);

  const [selected, setSelected] = useState(documentVersionId ?? '');
  const [mode, setMode] = useState('single');
  const [length, setLength] = useState('short');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setSelected(documentVersionId ?? ''); }, [documentVersionId]);

  const document = documents.find(d => d.versionId === selected);
  const available = !!document && ['ready', 'parsed', 'partial', 'completed'].includes(document.status);
  const matching = audios.filter(a => (a.body.sourceVersionIds as string[] ?? []).includes(selected));
  const existing = matching.find(a => (isLocale(a.outputLocale)?a.outputLocale:isLocale(a.body.outputLocale)?a.body.outputLocale:undefined) === contentLocale && (a.body.mode ?? 'single') === mode && (a.body.length ?? 'short') === length && a.body.audioKey);
  const active = jobs.find(j => j.kind === 'audio' && j.documentVersionId === selected && ['queued', 'running'].includes(j.state) && (!isLocale(j.outputLocale)||j.outputLocale===contentLocale));
  const focusedAudio=focusAudioId?audios.find(a=>a.id===focusAudioId):undefined;
  const visible = focusedAudio?[focusedAudio]:selected ? matching : audios;
  const pendingScript = active && !visible.some(a => a.id === active.id || a.id === active.result);

  function selectDocument(value: string) {
    setSelected(value);
    const url = new URL(location.href);
    if (value) url.searchParams.set('document', value);
    else url.searchParams.delete('document');
    history.replaceState(null, '', url);
  }

  async function generate() {
    setSending(true);
    setError('');
    try {
      await requestCourseJob(courseId, 'audio', {mode, length, documentVersionId: selected});
      reportCourseLearning('audio_requested', 'started');
      onStarted();
    } catch (e) {
      setError((e as Error).message);
      reportCourseLearning('audio_generation_failed', 'failed');
    } finally { setSending(false); }
  }

  async function retry(id: string) {
    setSending(true);
    setError('');
    try {
      await courseRequest(courseId, 'jobs', {action: 'retry', id});
      onStarted();
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  }

  useRequestedGeneration(startRequested,available,!!active||sending||!!existing,generate);
  return <section className="v2-panel v2-listening">
    <header className="v2-listening-intro">
      <h2><Headphones aria-hidden="true"/>{uiText("听重点")}</h2>
    </header>
    <section className="v2-listening-setup" aria-label={uiText("讲解设置")}>
      {!active&&<FieldGroup>
        {(!documentVersionId||documents.length>1)&&<Field className="v2-listening-source">
          <FieldLabel htmlFor="listen-source">{uiText("资料")}</FieldLabel>
          <Select value={selected || 'all'} onValueChange={value => selectDocument(value === 'all' ? '' : value)} disabled={!documents.length||sending}>
            <SelectTrigger id="listen-source"><SelectValue placeholder={uiText("选择一份资料")}/></SelectTrigger>
            <SelectContent><SelectGroup><SelectItem value="all">{uiText("选择一份资料")}</SelectItem>{documents.map(d => <SelectItem key={d.versionId} value={d.versionId}>{d.title}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
        </Field>}
        <ListeningChoices label={uiText("讲解深度")} value={length} onChange={setLength} disabled={sending} options={[
          ['short', '重点速听', '约 3 分钟'], ['long', '详细回顾', '约 6 分钟'],
        ]}/>
        <ListeningChoices label={uiText("讲解形式")} value={mode} onChange={setMode} disabled={sending} options={[
          ['single', '单人讲解'], ['dialogue', '双人问答'],
        ]}/>
      </FieldGroup>}
      {document && !available && <Button asChild variant="link"><Link href={`/courses/${courseId}?tab=materials`}>{uiText("查看解析进度")}</Link></Button>}
      <CourseError message={uiText.error(error)}/>
      {!active&&<div className="v2-listening-actions">
        {!documents.length ? <Button asChild><Link href={`/courses/${courseId}?tab=materials`}>{uiText("导入课程资料")}</Link></Button> : existing ? <>
          <Button onClick={() => window.document.getElementById(`audio-${existing.id}`)?.scrollIntoView({behavior: 'smooth', block: 'center'})}><Headphones data-icon="inline-start"/>{uiText("继续收听")}</Button>
          <Button variant="ghost" disabled={!available || !!active || sending} onClick={() => void generate()}>{uiText("重新生成")}</Button>
        </> : <Button disabled={!available || !!active || sending} onClick={() => void generate()}>
          <Headphones data-icon="inline-start"/>
          <AiButtonLabel busy={sending} label={uiText("生成讲解")}/>
        </Button>}
      </div>}
      {pendingScript && <div className="v2-listening-pending learning-generation-progress">
        <AiActivity state={active.state==='queued'?'queued':'running'} label={active.state==='queued'?uiText("正在准备"):uiText("正在整理讲稿")} variant="content" skeleton={active.state!=='queued'}/>
      </div>}
    </section>
    {visible.map(a => <AudioPlayer key={a.id} courseId={courseId} learnerId={learnerId} audio={a} job={jobs.find(j => j.id === a.id || j.result === a.id)} onRetry={id => void retry(id)} onSource={onSource}/>)}
  </section>;
}
