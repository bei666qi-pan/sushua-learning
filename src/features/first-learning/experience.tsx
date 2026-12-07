'use client';
import {useLocale} from 'next-intl';
import {useUiText} from '@/i18n/text';

import React,{lazy,Suspense,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,BookOpen,Check,Mic} from 'lucide-react';
import {LoadingState} from '@/components/ui/loading-state';
import {TeacherFace} from '@/features/tutoring/teacher-face';
import {Button} from '@/components/ui/button';
import {Tabs,TabsContent,TabsList,TabsTrigger} from '@/components/ui/tabs';
import {NavigationLink} from '@/components/study/navigation-link';
import {NoteDocument} from '@/features/courses/note-document';
import {StudyQuestion} from '@/features/quiz/study-view';
import {localGrade,type StudyAnswer} from '@/features/quiz/study-model';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {completeSample} from './progress';
import {learningSample,SAMPLE_VERSION,STARTER_IMPORT_HREF} from './sample';

const TeacherChat=lazy(()=>import('@/features/tutoring/teacher-chat').then(module=>({default:module.TeacherChat})));

export function StarterExperience(){
 const {learnerId}=useStudyLibrary(true);
 return <SampleExperience key={learnerId} learnerId={learnerId}/>;
}
export function SampleExperience({learnerId}:{learnerId?:string}){
 const uiText = useUiText();
 const sample = learningSample(useLocale());

 const [tab,setTab]=useState('notes'),[answer,setAnswer]=useState<StudyAnswer>();
 const [tutorOpen,setTutorOpen]=useState(false),[tutorLoaded,setTutorLoaded]=useState(false);
 const feedback=useRef<HTMLDivElement>(null);
 const previousLearner=useRef(learnerId);
 useEffect(()=>{
  if(previousLearner.current&&previousLearner.current!==learnerId){setAnswer(undefined);setTab('notes');setTutorOpen(false);setTutorLoaded(false);}
  previousLearner.current=learnerId;
 },[learnerId]);
 useEffect(()=>{trackLearningEvent('starter_sample_opened',SAMPLE_VERSION);},[]);
 useEffect(()=>{if(answer)feedback.current?.focus();},[answer]);
 function choose(selected:string[]){
  if(answer)return;setAnswer(localGrade(sample.question,selected));completeSample(learnerId);
  trackLearningEvent('starter_sample_answered',`${learnerId??'anonymous'}:${SAMPLE_VERSION}`);
 }
 return <main className="v2-page starter-experience" aria-label={uiText("速刷体验示例")}>
  <div className="starter-experience-topline"><NavigationLink className="starter-back" href="/home"><ArrowLeft size={16} aria-hidden="true"/>{uiText("返回首页")}</NavigationLink><span className="starter-sample-label"><BookOpen aria-hidden="true"/>{uiText("体验示例")}</span></div>
  <header className="starter-experience-heading"><h1>{sample.title}</h1></header>
  <Tabs value={tab} onValueChange={setTab}>
   <TabsList variant="line" aria-label={uiText("示例内容")}><TabsTrigger value="notes">{uiText("笔记")}</TabsTrigger><TabsTrigger value="source">{uiText("原文")}</TabsTrigger><TabsTrigger value="practice">{uiText("练习")}</TabsTrigger></TabsList>
   <TabsContent value="notes"><article className="starter-reading"><NoteDocument content={sample.note} sources={sample.sources} sourceControl={false} showOutline={false}/><div className="starter-reading-actions"><Button variant="ghost" onClick={()=>setTab('source')}>{uiText("查看原文依据")}</Button><Button onClick={()=>setTab('practice')}>{uiText("试答一题")}<ArrowRight data-icon="inline-end"/></Button></div></article></TabsContent>
   <TabsContent value="source"><article id="starter-source" className="starter-reading"><h2>{uiText("相关与因果 · 示例原文")}</h2><p className="starter-source-text">{sample.source}</p><div className="starter-reading-actions"><Button variant="ghost" onClick={()=>setTab('notes')}>{uiText("返回笔记")}</Button><Button onClick={()=>setTab('practice')}>{uiText("试答一题")}<ArrowRight data-icon="inline-end"/></Button></div></article></TabsContent>
   <TabsContent value="practice"><article className="starter-reading"><p className="starter-question-caption">{uiText("试答一题")}</p><StudyQuestion question={sample.question} selected={answer?.selected??[]} disabled={!!answer} correctness={answer?.correctness} onChange={choose}/>
    {answer&&<div className="starter-answer" ref={feedback} tabIndex={-1} role="status"><h2>{answer.correctness==='correct'?<><Check size={20} aria-hidden="true"/>{uiText("答对了")}</>:uiText("答案是 C，一起看一下原因")}</h2><p>{sample.question.explanation}</p><div className="starter-answer-actions"><Button variant="ghost" onClick={()=>setTab('source')}>{uiText("回到原文核对")}</Button><Button variant="outline" disabled={!learnerId} onClick={()=>{setTutorLoaded(true);setTutorOpen(v=>!v);}} aria-expanded={tutorOpen} aria-controls="starter-tutor"><TeacherFace size={22}/>{tutorOpen?uiText("收起 AI 辅导"):uiText("AI 辅导")}</Button></div></div>}
   </article></TabsContent>
  </Tabs>
  {tutorLoaded&&answer&&<div id="starter-tutor" className="starter-tutor" hidden={!tutorOpen||tab!=='practice'}><Suspense fallback={<LoadingState label={uiText("正在打开辅导…")}/>}><TeacherChat key={learnerId} learnerId={learnerId} inline initialQuestion={uiText("请讲解这道题，帮我理解我的选择。")} context={{id:'starter:'+SAMPLE_VERSION,text:`这是速刷的体验示例，不是用户上传的资料。请围绕示例与后续问题辅导。示例原文：${sample.source}\n题目：${sample.question.stem}\n选项：${sample.question.options?.map(option=>option.value+' '+option.label).join('；')}\n用户选择：${answer.selected.join('、')}；正确答案：C。`}}/></Suspense></div>}
  <footer className="starter-next" data-completed={!!answer} aria-label={uiText("开始使用自己的内容")}><h2>{answer?uiText("换成你的资料，继续学"):uiText("用自己的资料学习")}</h2><div className="starter-own-actions"><Button variant={answer?'default':'outline'} asChild><NavigationLink href={STARTER_IMPORT_HREF} onClick={()=>trackLearningEvent('starter_material_opened')}>{uiText("导入资料")}<ArrowRight data-icon="inline-end"/></NavigationLink></Button>{answer&&<Button variant="ghost" asChild><NavigationLink href="/classroom"><Mic data-icon="inline-start"/>{uiText("开始上课")}</NavigationLink></Button>}</div></footer>
 </main>;
}
