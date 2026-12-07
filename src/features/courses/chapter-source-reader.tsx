'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useState} from 'react';
import {SourceText} from './source-text';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {SourceReadingView} from './source-reading-view';
import {useSourceOrganization} from './use-source-organization';
import {courseRequest} from './client';
import {useDocumentChapters} from './document-chapter-scope';
import {SourceReviewPanel} from '../documents/source-review-panel';
import {NoteDocument} from './note-document';
import type {ReadingSource} from './reading-chapter-model';
import type {DocumentOrganizationView} from './document-organization-contract';
const isRunning=(value:DocumentOrganizationView)=>!!value.task&&['queued','generating'].includes(value.task.state);
export function ChapterSourceReader({courseId,learnerId,documentVersionId}:{courseId:string;learnerId:string;documentVersionId:string}){
 const uiText = useUiText();

 const scope=useDocumentChapters(),chapter=scope?.selected,identity=`${courseId}:${learnerId}:${documentVersionId}:${chapter??''}`;
 const [snapshot,setSnapshot]=useState<{identity:string;sources:ReadingSource[];sourceFormat?:'plain'|'markdown'}>();
 const organization=useSourceOrganization<DocumentOrganizationView>({courseId,learnerId,resource:chapter?`document-organization/${documentVersionId}/${chapter}`:undefined,isRunning});
 const read=useCallback(async(signal:AbortSignal)=>{
  const value=await courseRequest<{learnerId:string;sources:ReadingSource[];sourceFormat?:'plain'|'markdown'}>(courseId,`reading/${documentVersionId}/chapters/${chapter}`,undefined,undefined,learnerId,signal);
  if(value.learnerId!==learnerId)throw Error('学习身份已变化，请刷新页面。');return {sources:value.sources,sourceFormat:value.sourceFormat};
 },[courseId,learnerId,documentVersionId,chapter]);
 const source=useResumableRead(chapter?read:undefined,value=>setSnapshot({identity,...value}));
 const loaded=snapshot?.identity===identity?snapshot:undefined,{value,busy,running,original,onOriginalChange}=organization,task=value?.task;
 const retry=async()=>{await Promise.all([source.reload(),organization.reload()]);};
 const organize=()=>{if(!value||running||task?.uncertain)return;void organization.create(`sushua.document-edit:${learnerId}:${courseId}:${documentVersionId}:${chapter}`);};
 return <SourceReadingView label={uiText("资料章节正文")} organization={{hasOrganized:!!value?.applied,original,onOriginalChange,disabled:!value||running||task?.uncertain,activity:busy?'submitting':running?'running':undefined,onOrganize:organize}} loading={!!scope&&!loaded&&!(value?.applied&&!original)&&source.loading} empty={!!loaded&&!loaded.sources.length&&!value?.applied} error={source.error||organization.error} onRetry={retry} notice={organization.actionError||task?.state==='failed'&&(task.uncertain?'整理结果待确认，原始内容仍可阅读。':task.error??'整理暂未完成，原始内容仍可阅读。')}>
  {!scope?<SourceReviewPanel embedded documentVersionId={documentVersionId}/>:value?.applied&&!original?<NoteDocument content={value.applied.content} label={uiText("整理版原文")} sourceControl={false} showOutline={false}/>:loaded?loaded.sources.map(source=><div key={source.id} data-source-block={source.id} data-source-page={source.page}><SourceText text={source.text} blockType={source.blockType} format={loaded.sourceFormat}/></div>):null}
 </SourceReadingView>;
}
