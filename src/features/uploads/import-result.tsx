'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect} from 'react';
import Link from 'next/link';
import {ChevronDown,ListChecks} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {EnergyRecoveryLink} from '@/features/energy/client';
import {trackLearningEvent} from '../analytics/tracker';
import {ContinueGeneration,managementHref} from '../learning/continue-generation';
import {generationOutcomeReason,MaterialNoteResult,SavedMaterialOutcome} from '../learning/preparation-result';
import {learningHref} from '@/features/continuity/model';
import type {PreparationView} from '../learning/preparation';
import {processingState} from './processing';
import {coverageNotice} from '../documents/coverage-notice';

/** Each saved document has one compact outcome per requested output. */
export function MaterialImportResult({value,onRetry,busy=false,extraAction}:{value:PreparationView;onRetry:()=>void;busy?:boolean;extraAction?:React.ReactNode}){
 const uiText = useUiText();

 const ready=value.readyCount>0,active=['waiting','running'].includes(value.state);
 const reason=generationOutcomeReason(value.errorCode,value.readyCount),parseFailed=['parse','scan'].includes(value.failureStage??'');
 const energy=value.errorCode==='energy_insufficient'||value.errorCode==='energy_confirmation_required';
 const uncertain=value.errorCode==='question_generation_outcome_unknown';
 const retry=!active&&!!value.errorCode&&value.canRetry!==false&&value.errorCode!=='document_parse_recovery_unconfirmed'&&!uncertain&&!energy&&!['content','quality','safety'].includes(reason?.kind??'');
 const notice=!active&&uncertain?(ready?'已有题目可先练习，其余题目的结果尚未确认。':'练习题结果尚未确认，原资料已保存。'):ready?undefined:active?value.queue?'空闲后自动继续。':'正在根据资料生成。':parseFailed?processingState({type:'document.parse',state:'failed',error_code:value.errorCode??undefined}).message:reason?.detail;
 const sourceHref=`/learn/${value.workspaceId}?document=${value.documentVersionId}&view=source`;
 const contentReady=(ready&&value.generateQuestions!==false)||!!value.notes?.noteId;
 useEffect(()=>{if(contentReady)trackLearningEvent('learning_ready',value.id);},[contentReady,value.id]);
 if(!active&&!ready&&!value.notes?.noteId&&!energy&&!value.notes?.errorCode?.startsWith('energy_')&&!(value.generateQuestions===false&&value.notes))return <SavedMaterialOutcome value={value} onRetry={onRetry} compact extraAction={extraAction}/>;
 return <div className="import-learning-outcomes">
  {value.generateQuestions!==false&&<section className="import-output" aria-label={uiText("练习题结果")}>
   <span className="import-output-icon" aria-hidden="true"><ListChecks size={20}/></span>
   <div className="import-output-copy"><div className="import-output-title"><h4>{ready?uiText("{v0} 道练习题", {v0: String(value.readyCount)}):uiText("练习题")}</h4><span data-state={active?'active':ready?'ready':'attention'}>{active?uiText("生成中"):ready?uiText("已就绪"):value.state==='paused'?uiText("已暂停"):uiText("未完成")}</span></div>{notice&&<p role={!active&&value.errorCode?'alert':'status'}>{uiText(notice)}</p>}</div>
   <div className="import-output-actions">{ready&&<Button asChild><Link href={learningHref({kind:'practice',workspaceId:value.workspaceId,documentVersionId:value.documentVersionId})}>{uiText("开始练习")}</Link></Button>}{energy&&<EnergyRecoveryLink code={value.errorCode??undefined} compact/>}{retry&&<Button variant="outline" disabled={busy} onClick={onRetry}>{busy?uiText("正在提交…"):parseFailed?uiText("重新解析"):uiText("继续生成")}</Button>}</div>
  </section>}
  <MaterialNoteResult value={value} onParseRetry={onRetry} compact/>
  {value.generateQuestions===false&&value.parseCoverage&&!value.parseCoverage.complete&&<p className="preparation-partial-note" role="status">{coverageNotice(value.parseCoverage)}</p>}
  {(value.readable||value.generateQuestions!==false)&&<div className="import-result-tools">
   {value.readable&&<Link href={sourceHref}>{uiText("查看原文")}</Link>}
   {value.generateQuestions!==false&&<details className="import-result-details"><summary>{uiText("处理详情")}<ChevronDown size={14} aria-hidden="true"/></summary><div>
    <p>{uiText("已生成")}{value.readyCount} {uiText("道")}{value.targetCount>0?uiText(" · 目标 {v0} 道", {v0: String(value.targetCount)}):''}</p>
    {value.parseCoverage&&!value.parseCoverage.complete&&<p>{coverageNotice(value.parseCoverage)}</p>}
    {value.questionVersionIds.length>0&&<div><Link href={managementHref(value.workspaceId,value.documentVersionId,value.learnHref)}>{uiText("题目管理")}</Link><ContinueGeneration value={value}/></div>}
   </div></details>}
  </div>}
  {extraAction&&<div className="import-result-extra">{extraAction}</div>}
 </div>;
}
