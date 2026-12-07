'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {publicBankDisplayTitle,stageLabel} from '@/features/public-banks/catalog';
import React,{useEffect,useRef,useState} from 'react';
import type {Question} from '@/lib/types';
import {StudyBackLink} from '@/components/study/app-shell';
import {StudyLoading} from '@/components/study/study-loading';
import {EmptyState} from '@/components/study/primitives';
import {rememberBank} from '@/features/quiz/bank-bookmarks';
import {useRememberStudy,useStudyLibrary} from '@/features/workspace/use-study-library';
import {StudyView} from '@/features/quiz/study-view';
import {bankQuestion,localGrade,type StudyQuestionData} from '@/features/quiz/study-model';
import {bankProgressKey,hasBankProgress,restoreBankProgress,type BankProgress} from '@/features/quiz/bank-progress';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {BankTutorPanel} from '@/features/tutoring/bank-panel';
import {useBankObservation} from '@/features/engagement/use-bank-observation';
export function QuizApp({slug}:{slug:string;legacyClaimEnabled?:boolean;pendingLegacyClaim?:boolean}){
 const uiText = useUiText();

 const [data,setData]=useState<{title:string;originalTitle:string;titleSummary?:string;questions:StudyQuestionData[];public:boolean}|null>(null),[progress,setProgress]=useState<BankProgress|null>(null),[loadedKey,setLoadedKey]=useState(''),[verifiedKey,setVerifiedKey]=useState(''),[verificationError,setVerificationError]=useState(''),[verifyAgain,setVerifyAgain]=useState(0),[legacyAvailable,setLegacyAvailable]=useState(false),[error,setError]=useState(''),[storageError,setStorageError]=useState(''),[retry,setRetry]=useState(0);
 const progressRef=useRef<BankProgress|null>(null),hints=useRef<Record<string,number>>({});
 const studyIdentity=useStudyLibrary(false);
 const {enabled:identityEnabled,reload:reloadIdentity}=studyIdentity;
 const recordPublicAnswer=useBankObservation(studyIdentity.learnerId,data?.public===true);
 const identity=studyIdentity.learnerId??(!identityEnabled?'local-browser':undefined),storageKey=identity?bankProgressKey(identity,slug):undefined;
 const keyRef=useRef(storageKey),verifiedRef=useRef('');keyRef.current=storageKey;
 useRememberStudy(data&&loadedKey===storageKey&&verifiedKey===storageKey?{kind:'bank',id:slug,title:data.title}:null);
 useEffect(()=>{
  let active=true,request:AbortController|undefined;
  const verify=()=>{
   request?.abort();verifiedRef.current='';setVerifiedKey('');setVerificationError('');
   if(!storageKey||!identity)return;
   if(!identityEnabled){verifiedRef.current=storageKey;setVerifiedKey(storageKey);return;}
   if(document.visibilityState==='hidden')return;
   const controller=new AbortController();request=controller;
   void fetch('/api/v1/ai-consent',{credentials:'same-origin',cache:'no-store',signal:controller.signal}).then(async response=>{const body=await response.json();if(!response.ok||typeof body?.data?.learnerId!=='string')throw Error('学习身份暂时无法读取，请重试。');if(!active||controller.signal.aborted||keyRef.current!==storageKey)return;if(body.data.learnerId!==identity){setVerificationError('学习身份已变化，请重新读取。');reloadIdentity();return;}verifiedRef.current=storageKey;setVerifiedKey(storageKey);}).catch(()=>{if(active&&!controller.signal.aborted)setVerificationError('学习身份暂时无法读取，请重试。');});
  };
  const visible=()=>{if(document.visibilityState==='hidden'){request?.abort();verifiedRef.current='';setVerifiedKey('');}else verify();};
  verify();document.addEventListener('visibilitychange',visible);window.addEventListener('focus',verify);
  return()=>{active=false;request?.abort();document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',verify);};
 },[identity,storageKey,identityEnabled,reloadIdentity,verifyAgain]);
 function persist(next:BankProgress,key=storageKey){if(!key||keyRef.current!==key||verifiedRef.current!==key)return false;progressRef.current=next;setProgress(next);try{localStorage.setItem(key,JSON.stringify(next));setStorageError('');return true;}catch{setStorageError('浏览器暂时无法保存本机进度，请保留此页后重试。');return false;}}
 useEffect(()=>{const abort=new AbortController();setData(null);setProgress(null);setLoadedKey('');setLegacyAvailable(false);setError('');progressRef.current=null;hints.current={};
  if(!storageKey||verifiedKey!==storageKey)return()=>abort.abort();
  const ownerKey=localStorage.getItem(`sushua:owner:${slug}`);void fetch(`/api/banks/${encodeURIComponent(slug)}`,{signal:abort.signal,headers:ownerKey?{'x-owner-key':ownerKey}:{}}).then(async res=>{const body=await res.json();if(!res.ok)throw Error(body.error??'题库暂时无法读取。');if(abort.signal.aborted||keyRef.current!==storageKey||verifiedRef.current!==storageKey)return;if(!Array.isArray(body.questions))throw Error('题目列表不完整。');const questions=(body.questions as Question[]).map(bankQuestion);const title=body.bank.visibility==='public'?publicBankDisplayTitle(body.bank):body.bank.title;let old:unknown,legacy:unknown;try{old=JSON.parse(localStorage.getItem(storageKey)??'null');legacy=JSON.parse(localStorage.getItem(`sushua:prog:${slug}`)??'null');}catch{}const restored=restoreBankProgress(old,questions),prior=restoreBankProgress(legacy,questions);setData({title,public:body.bank.visibility==='public',originalTitle:body.bank.title,titleSummary:body.bank.visibility==='public'?(body.bank.catalogStatus==='ready'?`速刷 · ${body.bank.subjects?.join(" · ")} · ${stageLabel(body.bank)}`:"速刷 · 分类待补齐"):undefined,questions});setLegacyAvailable(!hasBankProgress(restored)&&hasBankProgress(prior));rememberBank({slug,title,count:questions.length},identity);persist(restored,storageKey);setLoadedKey(storageKey);if(body.bank.visibility==='public')trackLearningEvent('public_bank_started',restored.roundId);}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});return()=>abort.abort();
  // A changed identity clears the old view before loading the new local record.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[slug,retry,storageKey,verifiedKey]);
 const identityError=verificationError||(identityEnabled&&!studyIdentity.loading&&!identity?(studyIdentity.error||'学习身份暂时无法读取，请重试。'):'');
 if((!data||!progress||loadedKey!==storageKey||verifiedKey!==storageKey)&&!error&&!identityError)return <StudyLoading/>;
 if(!data||!progress||loadedKey!==storageKey||verifiedKey!==storageKey)return <main className="legacy-quiz"><StudyBackLink/><div className="mt-6"><EmptyState error mascot title={identityError||error}><button className="study-outline-button" onClick={()=>identityError?(reloadIdentity(),setVerifyAgain(n=>n+1)):setRetry(n=>n+1)}>{uiText("重试读取题库")}</button></EmptyState></div></main>;
 function restoreLegacy(){if(!data||!progressRef.current||hasBankProgress(progressRef.current))return;try{const raw=JSON.parse(localStorage.getItem(`sushua:prog:${slug}`)??'null'),restored=restoreBankProgress(raw,data.questions);if(hasBankProgress(restored)&&persist(restored))setLegacyAvailable(false);}catch{setStorageError('旧进度暂时无法读取，请重试。');}}
 return <>{legacyAvailable&&!hasBankProgress(progress)&&<section className="mx-auto mb-4 max-w-4xl rounded-xl border border-line bg-card p-4 text-sm"><p>{uiText("这台设备上有归属不明的旧进度，确认属于你后可继续。")}</p><button type="button" className="study-text-link min-h-11" onClick={restoreLegacy}>{uiText("继续旧进度")}</button></section>}<StudyView annotationSource={{kind:'bank',bankSlug:slug}} recallKey={identity?`${identity}:bank:${slug}`:undefined} title={data.title} questions={data.questions} answers={progress.answers} position={progress.position} onPosition={position=>{if(progressRef.current)persist({...progressRef.current,position});}} onSubmit={async(q,selected,self)=>{const current=progressRef.current;if(!current||current.answers[q.versionId])return;const saved=persist({...current,answers:{...current.answers,[q.versionId]:{...localGrade(q,selected,self),hintsUsed:hints.current[q.versionId]??0}}});if(data.public){if(saved)recordPublicAnswer();trackLearningEvent('public_bank_answered',`${current.roundId}:${q.versionId}`);}}} onRestart={async()=>{const current=progressRef.current!;const fresh=restoreBankProgress(null,data.questions);hints.current={};persist({...fresh,position:current.position});}} onComplete={async()=>{if(progressRef.current){persist({...progressRef.current,completed:true});if(data.public)trackLearningEvent('public_bank_completed',progressRef.current.roundId);}}} completed={progress.completed} error={storageError} onRetry={()=>{if(progressRef.current)persist(progressRef.current);}} assist={(q,answered,selected)=><BankTutorPanel key={`${slug}:${q.versionId}:${progress.roundId}`} slug={slug} questionId={Number(q.id)} roundId={progress.roundId} answered={answered} userChoice={progress.answers[q.versionId]?.correctness==='incorrect'?progress.answers[q.versionId].selected:undefined} response={progress.answers[q.versionId]?.selected??selected} onHintCount={count=>{hints.current[q.versionId]=count;}}/>}/></>;
}
