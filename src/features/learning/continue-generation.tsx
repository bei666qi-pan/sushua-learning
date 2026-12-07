'use client';
import {useUiText} from '@/i18n/text';

import {QuestionModeSelect} from './question-mode-select';
import type {QuestionMode} from './question-mode';
import React,{useRef,useState} from 'react';
import {preparationRequest} from './client';
import type {GenerationStrategy} from './generation-strategy';
import type {GenerationDifficulty} from '../generation/difficulty';
import type {PreparationView} from './preparation';
export const LEARNING_UPDATED='sushua:learning-updated';
export function ContinueGeneration({value}:{value:PreparationView}){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[count,setCount]=useState('10'),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [questionMode,setQuestionMode]=useState<QuestionMode>(value.questionMode??'auto');
 const [strategy,setStrategy]=useState<GenerationStrategy>(value.generationStrategy??'coverage'),[difficulty,setDifficulty]=useState<GenerationDifficulty>(value.difficulty??3);
 const key=useRef<string|null>(null),locked=useRef(false);
 if(value.canRetry===false||['waiting','running'].includes(value.state))return null;
 if(!value.canContinue)return value.materialGeneration?<p className="text-sm">{uiText("这份资料暂时没有更多可出的题，可补充资料后继续。")}</p>:null;
 async function start(custom=false){if(locked.current)return;const n=custom?Number(count):10;if(!Number.isInteger(n)||n<1||n>100){setError('请输入 1–100 之间的整数。');return;}locked.current=true;setBusy(true);setError('');key.current??=crypto.randomUUID();
  try{await preparationRequest(value.workspaceId,value.documentVersionId,{documentVersionId:value.documentVersionId,continue:true,requestKey:key.current,intent:'count',count:n,questionMode,...(custom?{strategy,difficulty}:{})});setOpen(false);window.dispatchEvent(new CustomEvent(LEARNING_UPDATED,{detail:{workspaceId:value.workspaceId,documentVersionId:value.documentVersionId}}));}catch(e){setError(e instanceof Error&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'暂时无法继续出题，请检查网络后重试。');}finally{locked.current=false;setBusy(false);}}
 return <div className="continue-generation"><button className="study-text-link min-h-11" type="button" disabled={busy} onClick={()=>void start()}>{busy?uiText("正在开始…"):uiText("继续出题")}</button><button className="study-text-link min-h-11" type="button" disabled={busy} aria-expanded={open} onClick={()=>{setOpen(!open);key.current=null;}}>{uiText("出题设置")}</button>{open&&<form className="continue-generation-form" onSubmit={e=>{e.preventDefault();void start(true);}}><QuestionModeSelect value={questionMode} onChange={v=>{setQuestionMode(v);key.current=null;}} disabled={busy}/><label>{uiText("新增题量")}<input type="number" min="1" max="100" value={count} disabled={busy} onChange={e=>{setCount(e.target.value);key.current=null;}}/></label><label>{uiText("出题方式")}<select disabled={busy} value={strategy} onChange={e=>{setStrategy(e.target.value as GenerationStrategy);key.current=null;}}><option value="coverage">{uiText("均匀覆盖")}</option><option value="priority">{uiText("重点优先")}</option><option value="random">{uiText("随机练习")}</option></select></label><label>{uiText("难度")}<select disabled={busy} value={difficulty} onChange={e=>{setDifficulty(Number(e.target.value) as GenerationDifficulty);key.current=null;}}><option value={1}>{uiText("基础")}</option><option value={3}>{uiText("适中")}</option><option value={5}>{uiText("挑战")}</option></select></label><p>{uiText("新题会加入练习末尾，已有答案会保留。")}</p><div className="flex gap-3"><button className="study-button" disabled={busy}>{busy?uiText("正在开始…"):uiText("开始出题")}</button><button className="study-text-link" type="button" disabled={busy} onClick={()=>setOpen(false)}>{uiText("取消")}</button></div>{error&&<p role="alert">{uiText.error(error)}</p>}</form>}{!open&&error&&<p role="alert">{uiText.error(error)}</p>}</div>;
}
export function managementHref(workspace:string,document:string,returnTo:string){return `/question-management/${workspace}?document=${document}&returnTo=${encodeURIComponent(returnTo)}`;}
