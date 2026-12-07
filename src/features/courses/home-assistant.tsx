'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import {TeacherChat} from '@/features/tutoring/teacher-chat';
import {TeacherFace} from '@/features/tutoring/teacher-face';
import {readSiteAiStatus} from '@/features/ai/site-consent-browser';
import {ArrowUp,LoaderCircle} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {LearningAssistant} from './learning-assistant';
import type {LearningTarget} from '@/features/continuity/model';
export function HomeLearningAssistant({learnerId,target,title}:{learnerId?:string;target?:LearningTarget;title?:string}){
 const uiText = useUiText();

 const [scoped,setScoped]=useState(false);

 const [identity,setIdentity]=useState(learnerId),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 useEffect(()=>{if(learnerId){setIdentity(learnerId);return;}let alive=true;void readSiteAiStatus().then(s=>{if(alive){setIdentity(s.learnerId);setError('');}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:'unavailable');});return()=>{alive=false;};},[learnerId,attempt]);
 return <section className="learning-home-ask" aria-label={uiText("AI 助手")}>{identity?<TeacherChat key={identity} home inline learnerId={identity} headerActions={target&&<Button className="home-assistant-context" size="sm" variant="ghost" aria-label={uiText("围绕{v0}提问", {v0: String(title??uiText("这次学习"))})} onClick={()=>setScoped(true)}>{uiText("问这项学习")}</Button>}/>:<div className="upload-teacher home-learning-assistant home-assistant-loading" aria-busy={!error}><header className="upload-teacher-header"><TeacherFace size={32} alt=""/><h2>{uiText("问小团子")}</h2></header><div className="teacher-compose home-assistant-compose"><textarea id="home-ai-question" aria-label={uiText("向小团子提问")} rows={2} disabled placeholder={uiText("问知识点、问怎么学…")}/><div className="teacher-compose-actions">{error==='authentication_required'?<Button variant="ghost" asChild><a href="/login?next=%2Fhome">{uiText("重新登录")}</a></Button>:error&&<Button variant="ghost" onClick={()=>setAttempt(n=>n+1)}>{uiText("重新连接助手")}</Button>}<Button size="icon" className="home-assistant-send" disabled aria-label={error?uiText("助手暂不可用"):uiText("正在加载助手")}>{error?<ArrowUp aria-hidden="true"/>:<LoaderCircle className="home-assistant-spinner" aria-hidden="true"/>}</Button></div></div><span className="sr-only" role="status">{error?uiText("助手暂不可用"):uiText("正在加载助手")}</span></div>}{scoped&&target&&<LearningAssistant open learnerId={learnerId} onOpenChange={setScoped} scope={{workspaceId:target.workspaceId,context:target.classroomId?{kind:'classroom',classroomId:target.classroomId}:{kind:'course'},label:title??'这次学习'}}/>}</section>;
}
