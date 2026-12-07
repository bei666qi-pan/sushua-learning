'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {LoadingState} from '@/components/ui/loading-state';
import {courseRequest} from './client';
import {CourseNavigationLink as Link} from './navigation-link';
import {ArrowLeft} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Field,FieldLabel} from '@/components/ui/field';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {DeckPanel} from '@/features/flashcards/deck-panel';
import {MaterialFlashcardPanel} from '@/features/flashcards/material-generation-panel';
import {ReviewPanel} from '@/features/flashcards/review-panel';
import {importHref} from '@/features/uploads/import-session';
import {useReviewSummary} from './use-review-summary';
import type {CourseDetail} from './model';

type SectionScope={sessionId:string;sectionId:string;learnerId:string};
type SectionCards={workspaceId:string;learnerId:string;sessionId:string;sectionId:string;documentVersionId:string;jobId?:string};
export function CourseFlashcards({courseId,documents,documentVersionId,section,onStartReview,createNew=false,startRequested=false}:{courseId:string;documents:CourseDetail['documents'];documentVersionId?:string;section?:SectionScope;onStartReview?:()=>void;createNew?:boolean;startRequested?:boolean}){
 const uiText = useUiText();

 if(documentVersionId)return <section className="course-source-flashcards" aria-label={uiText("当前资料闪卡")}><div className="course-source-flashcard-form">{section&&!createNew?<SectionCardSource key={`${section.learnerId}:${section.sessionId}:${section.sectionId}:${documentVersionId}`} courseId={courseId} documentVersionId={documentVersionId} {...section} onStartReview={onStartReview}/>:<MaterialFlashcardPanel workspaceId={courseId} documentVersionId={documentVersionId} compact startRequested={startRequested} onStartReview={onStartReview}/>}</div></section>;
 return <CourseFlashcardLibrary courseId={courseId} documents={documents}/>;
}
function SectionCardSource({courseId,documentVersionId,sessionId,sectionId,learnerId,onStartReview}:{courseId:string;documentVersionId:string;onStartReview?:()=>void}&SectionScope){
 const uiText = useUiText();

 const [value,setValue]=useState<SectionCards>();
 const read=useCallback(async(signal:AbortSignal)=>{
  const result=await courseRequest<SectionCards>(courseId,`sessions/${sessionId}/learn?kind=cards&section=${sectionId}`,undefined,undefined,learnerId,signal);
  if(result.workspaceId!==courseId||result.learnerId!==learnerId||result.sessionId!==sessionId||result.sectionId!==sectionId||result.documentVersionId!==documentVersionId)throw Error('学习内容已变化，请重新打开。');
  return result;
 },[courseId,documentVersionId,sessionId,sectionId,learnerId]);
 const state=useResumableRead(read,setValue);
 if(state.error)return <div role="alert"><p>{uiText.error(state.error)}</p><Button variant="ghost" onClick={()=>void state.reload()}>{uiText("重新读取")}</Button></div>;
 if(!value)return <LoadingState label={uiText("正在读取闪卡…")}/>;
 return <MaterialFlashcardPanel workspaceId={courseId} documentVersionId={documentVersionId} compact acceptedJob={value.jobId?{id:value.jobId,learnerId}:undefined} onStartReview={onStartReview}/>;
}
function CourseFlashcardLibrary({courseId,documents}:{courseId:string;documents:CourseDetail['documents']}){
 const uiText = useUiText();

 const [selected,setSelected]=useState(documents.length===1?documents[0].versionId:'');
 const {data,error,retry}=useReviewSummary(courseId);
 const ready=!error&&data?.flashcards.state==='ready';
 const summary=ready?data.flashcards.items.find(item=>item.courseId===courseId):undefined;
 const due=summary?.dueCount??0,newCount=summary?.newCount??0;
 const queue=due>0?'due':newCount>0?'new':undefined;
 const [initialQueue,setInitialQueue]=useState<'due'|'new'>();
 if(queue&&!initialQueue)setInitialQueue(queue);
 return <div className="v2-course-flashcards">
  <Link className="review-back" href={`/courses/${courseId}?tab=cards`}><ArrowLeft aria-hidden="true"/>{uiText("返回复习")}</Link>
  <header className="review-library-heading"><div><h2>{uiText("闪卡")}</h2>{ready&&summary&&<p>{[due>0?`${due} 张待复习`:'',newCount>0?`${newCount} 张新卡`:''].filter(Boolean).join(' · ')||(summary?uiText("暂无到期闪卡"):'')}</p>}</div>
  </header>
  {(error||data?.flashcards.state==='error')&&<div role="alert" className="review-inline-error"><span>{uiText("复习数量暂时无法读取")}</span><Button variant="ghost" onClick={()=>void retry()}>{uiText("重试")}</Button></div>}
  {initialQueue&&<ReviewPanel workspaceId={courseId} initialQueue={initialQueue} embedded inPlace/>}
  <DeckPanel workspaceId={courseId} reviewsEnabled embedded primaryGeneration={!!ready&&!summary}
   toolbar={<Link className="v2-text-link" href={`/courses/${courseId}?tab=cards&mode=match`}>{uiText("概念配对")}</Link>}
   generation={<div className="v2-card-generation-form">
    {!documents.length?<div className="v2-recovery"><p>{uiText("先导入课程资料，再生成闪卡。")}</p><Button variant="outline" asChild><Link href={importHref({workspace:courseId,returnTo:`/courses/${courseId}?tab=cards&mode=flashcards`})}>{uiText("导入资料")}</Link></Button></div>:<>
     <Field><FieldLabel>{uiText("资料")}</FieldLabel><Select value={selected} onValueChange={setSelected}><SelectTrigger aria-label={uiText("闪卡来源")}><SelectValue placeholder={uiText("选择资料")}/></SelectTrigger><SelectContent><SelectGroup>{documents.map(document=><SelectItem key={document.versionId} value={document.versionId}>{document.title}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
     {selected&&<MaterialFlashcardPanel workspaceId={courseId} documentVersionId={selected} compact/>}
    </>}
   </div>}/>
 </div>;
}
