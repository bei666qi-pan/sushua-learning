'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React, {useEffect,useState} from 'react';
import Link from 'next/link';
import {GeneratedLearningResult} from '@/features/generation/generated-learning-result';
import {Button} from '@/components/ui/button';
import type {CourseArtifact} from './model';
type CardJob={id:string;state:string;checkpoint?:{cardVersionIds?:string[]}};
export function ClassResults({courseId,learnerId,note}:{courseId:string;learnerId:string;note:CourseArtifact}) {
 const uiText = useUiText();

 const ids=((note.body.followUps as {cardJobIds?:unknown[]}|undefined)?.cardJobIds??[]).filter((id):id is string=>typeof id==='string'&&/^[a-f\d-]{36}$/i.test(id));
 const key=ids.join(','),[jobs,setJobs]=useState<CardJob[]>([]),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{if(!key)return;const abort=new AbortController();let timer:ReturnType<typeof setTimeout>;
  async function load(){try{const rows=await Promise.all(key.split(',').map(async id=>{const response=await fetch(`/api/v1/jobs/${id}`,{credentials:'same-origin',cache:'no-store',headers:{'x-sushua-learner-id':learnerId},signal:abort.signal});if(!response.ok)throw Error('暂时无法读取闪卡进度，请重新读取。');return (await response.json()).data as CardJob;}));if(abort.signal.aborted)return;setJobs(rows);setError('');if(rows.some(j=>['queued','running','cancel_requested'].includes(j.state)))timer=setTimeout(()=>void load(),3000);}catch(e){if(!abort.signal.aborted)setError((e as Error).message);}}
  void load();return()=>{abort.abort();clearTimeout(timer);};
 },[key,learnerId,retry]);
 if(!key)return null;
 return <section className="v2-panel v2-class-results"><h2>{uiText("本节课的练习与闪卡")}</h2><div className="v2-actions"><Button variant="outline" asChild><Link href={`/courses/${courseId}?tab=practice`}>{uiText("查看课堂练习")}</Link></Button><Button variant="outline" asChild><Link href={`/courses/${courseId}?tab=materials`}>{uiText("回听录音 / 查看课件")}</Link></Button></div>{error&&<p role="alert">{uiText.error(error)}<Button variant="ghost" onClick={()=>setRetry(n=>n+1)}>{uiText("重新读取")}</Button></p>}{jobs.map((job,index)=>{const versions=job.checkpoint?.cardVersionIds??[];return <div key={job.id}><h3>{uiText("课堂资料")}{index+1} {uiText("· 闪卡")}</h3>{versions.length>0?<GeneratedLearningResult kind="flashcards" workspaceId={courseId} learnerId={learnerId} jobId={job.id} versionIds={versions}/>:<p role="status">{['queued','running','cancel_requested'].includes(job.state)?uiText("正在整理闪卡，你可以先学习笔记。"):uiText("这份资料的闪卡未生成，笔记仍可阅读。")}</p>}{job.state==='partially_succeeded'&&<p className="v2-muted">{uiText("资料依据有限，已保留能生成的闪卡。")}</p>}{['failed','dead_lettered','cancelled'].includes(job.state)&&<Button variant="outline" asChild><Link href={`/courses/${courseId}?tab=cards`}>{uiText("选择资料重新生成")}</Link></Button>}</div>;})}</section>;
}
