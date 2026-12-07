'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {AiActivity,AiButtonLabel} from '@/components/ui/ai-activity';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {v7 as uuidv7} from 'uuid';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {Field,FieldGroup,FieldLabel} from '@/components/ui/field';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import type {ShortAnswerFeedback} from './short-answer-model';
const labels={covered:'已覆盖',missing:'需要补充',incorrect:'需要修正',uncertain:'暂不能判断'};
export function ShortAnswerPractice({workspaceId,attemptId,learnerId,questionVersionId,value,onChange,referenceAnswer,disabled,onConfirm,onReveal}:{workspaceId:string;attemptId:string;learnerId:string;questionVersionId:string;value:string;onChange:(v:string)=>void;referenceAnswer:string[];disabled:boolean;onConfirm:(correct:boolean,feedbackId?:string)=>void;onReveal:()=>void}){
 const uiText = useUiText();

 const [feedback,setFeedback]=useState<ShortAnswerFeedback|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[showReference,setShowReference]=useState(false);
 const feedbackRef=useRef(feedback);feedbackRef.current=feedback;
 const latest=useRef(value);latest.current=value;const onChangeRef=useRef(onChange);onChangeRef.current=onChange;
 const alive=useRef(true),requestKey=useRef<{answer:string;key:string}|undefined>(undefined);
 const url=`/api/v1/attempts/${attemptId}/short-answer-feedback?workspaceId=${workspaceId}&questionVersionId=${questionVersionId}`;
 const request=useCallback(async(body?:unknown,key?:string,restore=false)=>{const feedbackId=!body&&!restore?feedbackRef.current?.id:undefined;const response=await fetch(url+(feedbackId?`&feedbackId=${feedbackId}`:''),{credentials:'same-origin',cache:'no-store',headers:{'x-expected-learner-id':learnerId,...(body?{'content-type':'application/json','idempotency-key':key??''}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Error(result.error?.message??'反馈暂未完成，可以对照参考答案自评。');return result.data as ShortAnswerFeedback|null;},[url,learnerId]);
 useEffect(()=>{alive.current=true;let pending=false;async function load(restore=false){if(pending)return;pending=true;try{const next=await request(undefined,undefined,restore);if(alive.current){setFeedback(next);if(restore&&next&&!latest.current.trim())onChangeRef.current(next.answer);}}catch{/* Local answer and self-assessment remain available. */}finally{pending=false;}}void load(true);const timer=setInterval(()=>{if(!document.hidden&&feedbackRef.current&&['queued','running'].includes(feedbackRef.current.state))void load();},2500);return()=>{alive.current=false;clearInterval(timer);};},[request]);
 async function check(){if(busy||!value.trim())return;setBusy(true);setError('');const answer=value.trim();if(requestKey.current?.answer!==answer)requestKey.current={answer,key:uuidv7()};try{const learner=await ensureSiteAiConsent();if(learner!==learnerId)throw Error('学习身份已变化，请刷新页面。');const next=await request({workspaceId,questionVersionId,answer,retry:feedback?.state==='failed'},requestKey.current.key);if(alive.current){setFeedback(next);setShowReference(false);}}catch(e){if(alive.current)setError((e as Error).message);}finally{if(alive.current)setBusy(false);}}
 const current=feedback?.answer===value.trim()?feedback:null,working=busy||!!current&&['queued','running'].includes(current.state);
 const reveal=()=>{setShowReference(true);onReveal();};
 return <section className="short-answer-practice" aria-label={uiText("短简答练习")}><FieldGroup><Field><FieldLabel htmlFor={'answer-'+questionVersionId}>{uiText("用自己的话说清楚")}</FieldLabel><Textarea id={'answer-'+questionVersionId} value={value} maxLength={10000} rows={4} disabled={disabled||busy} placeholder={uiText("先写下你的理解，再检查哪些地方需要补充。")} onChange={e=>{onChange(e.target.value);setError('');setShowReference(false);}}/></Field></FieldGroup>
  <div className="v2-actions"><Button disabled={disabled||working||!value.trim()} onClick={()=>void check()}><AiButtonLabel busy={working} label={current?.state==='failed'?uiText("重试反馈"):uiText("获取反馈")} pendingLabel="正在检查得分点…"/></Button><Button variant="ghost" disabled={disabled||busy} onClick={reveal}>{uiText("对照参考答案")}</Button></div>
  {working&&<AiActivity state={current?.state==='queued'?'queued':'running'} label={current?.state==='queued'?uiText("正在准备"):uiText("正在检查得分点")}/>}
  {error&&<p role="alert">{uiText.error(error)}</p>}{current?.state==='failed'&&<p role="status">{current.error||uiText("反馈尚未完成，答案已保留，也可以先自评。")}</p>}
  {current?.result&&<div className="short-answer-feedback" aria-live="polite"><p>{current.result.summary}</p><ul>{current.result.criteria.map(c=><li key={c.id}><strong>{labels[c.status]} · {current.criteria.find(x=>x.id===c.id)?.text}</strong><p>{c.comment}</p>{c.answerQuote&&<q>{c.answerQuote}</q>}</li>)}</ul><p>{current.result.suggestion}</p><small>{uiText("AI 反馈供订正参考，学习结果由你确认。")}</small></div>}
  {showReference&&<div className="short-answer-reference"><strong>{uiText("参考答案")}</strong><p>{referenceAnswer.join('\n')||uiText("这道题暂无完整参考答案。")}</p></div>}
  {(current?.result||showReference)&&<div className="v2-actions"><Button variant="outline" disabled={disabled||busy} onClick={()=>onConfirm(true,current?.result?current.id:undefined)}>{uiText("确认已理解")}</Button><Button variant="outline" disabled={disabled||busy} onClick={()=>onConfirm(false,current?.result?current.id:undefined)}>{uiText("还需要练习")}</Button></div>}
 </section>;
}
