'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import React,{useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {courseRequest} from '../courses/client';
import {BookOpen,BatteryLow} from 'lucide-react';
import {preparationRequest} from './client';
import {trackLearningEvent} from '../analytics/tracker';
import {processingState} from '../uploads/processing';
import {ProcessingProgress} from '../uploads/processing-progress';
import {AiDegradedState} from '@/components/study/ai-degraded-state';
import {Icon} from '@/components/study/icon';
import {learningHref} from '@/features/continuity/model';
import type {PreparationView} from './preparation';
import {ContinueGeneration,managementHref} from './continue-generation';
import {EnergyRecoveryLink} from '@/features/energy/client';
import {QueueNotice} from '@/components/study/queue-notice';
import {originalDisplayText} from './original-display';
import {coverageNotice} from '../documents/coverage-notice';
const isEnergyShortage=(code?:string|null)=>code==='energy_insufficient'||code==='energy_confirmation_required';
function PartialEnergyNotice({value}:{value:PreparationView}){
 const uiText = useUiText();

 if(!isEnergyShortage(value.errorCode))return null;
 return <div className="preparation-energy-notice" role="status"><BatteryLow aria-hidden="true"/><div className="preparation-energy-copy"><strong>{uiText("体力不足，未完整处理")}</strong><p>{value.readyCount>0?uiText("已有题目可先练习，剩余内容稍后继续。"):value.readable?uiText("已处理的资料已保存，补充体力后继续。"):uiText("原文件和进度已保存，补充体力后继续。")}</p></div><div className="preparation-energy-action"><EnergyRecoveryLink code={value.errorCode??undefined} compact/></div></div>;
}
const labels={waiting:'等待中',running:'整理中',complete:'已完成',partial:'部分完成',failed:'未完成',paused:'已暂停'};
export function PreparationResult(props:Parameters<typeof QuestionPreparationResult>[0]){
 const {value}=props;
 if(!['waiting','running'].includes(value.state)&&!value.readyCount&&!value.notes?.noteId&&value.documentKind!=='questions'&&!value.originalInventory?.length&&!isEnergyShortage(value.errorCode)&&!value.notes?.errorCode?.startsWith('energy_')&&!(value.generateQuestions===false&&value.notes))return <SavedMaterialOutcome value={value} onRetry={props.onRetry} onChooseAnother={props.onChooseAnother}/>;
 return <>{value.generateQuestions!==false&&<QuestionPreparationResult {...props}/>}<MaterialNoteResult value={value} onParseRetry={props.onRetry}/>{value.generateQuestions===false&&value.parseCoverage&&!value.parseCoverage.complete&&<p className="preparation-partial-note" role="status">{coverageNotice(value.parseCoverage)}</p>}</>;
}
/** Stored input is the outcome when background processing yields nothing usable. */
export function SavedMaterialOutcome({value,onRetry,onChooseAnother,compact=false,extraAction}:{value:PreparationView;onRetry?:()=>void;onChooseAnother?:()=>void;compact?:boolean;extraAction?:React.ReactNode}){
 const uiText = useUiText();

 const reason=generationOutcomeReason(value.errorCode,0);
 const media=/\.(?:mp3|m4a|wav|mp4|webm|mov)$/i.test(value.filename);
 const notice=value.errorCode==='document_parse_recovery_unconfirmed'?'资料未完整读取，原文件和已有内容已保留。':value.errorCode==='asr_no_speech'?'未识别到可用语音，请检查录音或换份资料。':value.errorCode==='ocr_recognition_unreliable'?'文字未能可靠识别，请查看原资料或换一份清晰文件。':value.errorCode==='insufficient_grounding'?(media?'识别到的教学内容不足以生成练习题，请检查录音或补充资料。':'可用内容不足以生成练习题，请补充资料后再试。'):undefined;
 const retry=onRetry&&value.canRetry!==false&&!['content','quality','safety'].includes(reason?.kind??'')&&!['ocr_recognition_unreliable','asr_no_speech','question_generation_outcome_unknown','document_parse_recovery_unconfirmed'].includes(value.errorCode??'');
 return <section className={compact?'import-output import-output-saved':'preparation-outcome'} aria-label={uiText("已保存资料")}><div className={compact?'import-output-copy':undefined}><h2>{uiText("资料已保存")}</h2>{notice&&<p>{notice}</p>}{value.parseCoverage&&!value.parseCoverage.complete&&<p>{coverageNotice(value.parseCoverage)}</p>}</div><div className={compact?'import-output-actions':'preparation-actions'}><Button asChild={!onChooseAnother} variant="outline" onClick={onChooseAnother}>{onChooseAnother?uiText("换份资料"):<a href={`/upload?mode=material&action=add&workspace=${value.workspaceId}`}>{uiText("换份资料")}</a>}</Button>{retry&&<Button variant="ghost" onClick={onRetry}>{uiText("重新整理")}</Button>}{value.readable&&<a className="study-text-link" href={`/learn/${value.workspaceId}?document=${value.documentVersionId}&view=source`}>{uiText("查看原文")}</a>}{extraAction}</div></section>;
}
export function MaterialNoteResult({value,onParseRetry,compact=false}:{value:PreparationView;onParseRetry?:()=>void;compact?:boolean}){
 const uiText = useUiText();

 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const notes=value.notes,only=value.generateQuestions===false;
 if(!notes&&!value.generateNotes)return null;
 const failed=notes?.state==='failed'||notes?.state==='cancelled',partial=!!notes?.noteId&&notes.state!=='complete';
 const energy=!!notes?.errorCode&&['energy_insufficient','energy_confirmation_required','energy_source_pending'].includes(notes.errorCode);
 const uncertain=notes?.errorCode==='material_summary_uncertain'||notes?.errorCode==='note_generation_uncertain';
 const parseFailed=only&&['scan','parse'].includes(value.failureStage??'');
 async function retry(){if(busy||!notes)return;setBusy(true);setError('');try{await courseRequest(value.workspaceId,'jobs',{action:'retry',id:notes.id});window.dispatchEvent(new CustomEvent('sushua:learning-updated',{detail:{workspaceId:value.workspaceId,documentVersionId:value.documentVersionId}}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <section className={compact?'import-output import-output-note':'material-note-result'} aria-label={uiText("总结笔记结果")}>
  {compact&&<span className="import-output-icon" aria-hidden="true"><BookOpen size={20}/></span>}
  <div className={compact?'import-output-copy':undefined}><h4>{!compact&&notes?.state==='complete'?uiText("总结笔记已生成"):uiText("总结笔记")}</h4><span>{partial?uiText("可先阅读"):notes?.noteId?uiText("已就绪"):failed||parseFailed?uiText("未完成"):uiText("整理中")}</span>
   {energy&&<p role="status">{notes?.noteId?uiText("体力不足，已有内容可读。"):uiText("体力不足，原资料已保存。")}</p>}
   {parseFailed&&value.errorCode==='document_parse_recovery_unconfirmed'&&<p role="status">{uiText("资料未完整读取，原文件和已有内容已保留。")}</p>}
   {uncertain&&<p role="status">{notes?.noteId?uiText("其余内容的整理结果尚未确认。"):uiText("整理结果尚未确认，原资料已保存。")}</p>}
   {!energy&&!uncertain&&failed&&notes?.error&&!notes.noteId&&<p role="status">{notes.error}</p>}
  </div>
  <div className={compact?'import-output-actions':'material-note-actions'}>
   {notes?.href&&<Button asChild variant={only||value.readyCount===0?'default':'outline'}><a href={notes.href}>{uiText("阅读笔记")}</a></Button>}
   {energy?<EnergyRecoveryLink code="energy_insufficient" compact={compact} requestId={notes?.resumeRequestId} work={notes?.resumeWork}/>:failed&&!parseFailed&&notes?.canRetry!==false&&notes?.state!=='cancelled'&&<Button variant="outline" disabled={busy} onClick={()=>void retry()}>{busy?uiText("正在提交…"):uiText("继续整理笔记")}</Button>}
   {parseFailed&&onParseRetry&&value.canRetry!==false&&value.errorCode!=='document_parse_recovery_unconfirmed'&&<Button variant="outline" onClick={onParseRetry}>{uiText("重新解析资料")}</Button>}
   {!compact&&only&&value.readable&&<a className="study-text-link" href={`/learn/${value.workspaceId}?document=${value.documentVersionId}&view=source`}>{uiText("查看原文")}</a>}
  </div>{error&&<p role="status">{uiText.error(error)}</p>}
 </section>;
}

function QuestionPreparationResult({value,onRetry,onAdjust,hideProgress=false,hideQueueNotice=false,onChooseAnother,onPurposeChanged}:{value:PreparationView;onRetry?:()=>void;onAdjust?:()=>void;hideProgress?:boolean;hideQueueNotice?:boolean;onChooseAnother?:()=>void;onPurposeChanged?:(next:PreparationView)=>void}){
 const uiText = useUiText();

 const reason=generationOutcomeReason(value.errorCode,value.readyCount);
 const parseFailed=value.failureStage==='parse'||value.failureStage==='scan';
 const active=['waiting','running'].includes(value.state),learnable=value.readyCount>0;
 useEffect(()=>{if(learnable)trackLearningEvent('learning_ready',value.id);},[learnable,value.id]);
 const ready=['complete','partial'].includes(value.state)&&learnable;
 const emptyOutcome=!active&&!learnable;
 const progress=preparationProgress(value,uiText);
 const review=value.questionVersionIds.length?managementHref(value.workspaceId,value.documentVersionId,value.learnHref):null;
 if(active&&value.queue&&!learnable&&!value.readable)return hideQueueNotice?null:<QueueNotice queue={value.queue}/>;
 if(value.errorCode==='original_questions_not_found')return <EmptyOriginalResult value={value} onChooseAnother={onChooseAnother} onPurposeChanged={onPurposeChanged}/>;
 if(value.documentKind==='questions'&&value.readable)return <>{active&&value.queue&&!hideQueueNotice&&<QueueNotice queue={value.queue}/>}<OriginalPreparation value={value} onRetry={onRetry}/></>;
 if(value.errorCode==='document_kind_uncertain')return <DocumentKindChoice value={value}/>;
 if(active&&value.readable&&value.chapters.length>0)return <PreparationGenerating value={value} hideQueueNotice={hideQueueNotice}/>;
 if(ready)return <ReadyPreparation value={value} reviewHref={review} onAdjust={onAdjust}/>;
 return <>
  {active&&value.queue&&!hideQueueNotice&&<QueueNotice queue={value.queue}/>}
  <div className={`preparation-outcome ${active&&!value.readyCount?'preparation-waiting':''}`}>
   {!active&&<><h2>{value.readyCount?value.state==='complete'?uiText("资料已准备好"):uiText("已有 {v0} 道题可以学", {v0: String(value.readyCount)}):active?value.queue?uiText("已排队"):uiText("正在整理学习内容"):value.state==='paused'?uiText("整理已暂停"):parseFailed?uiText("资料解析未完成"):reason?.kind==='content'?uiText("暂未找到可出题的依据"):uiText("题目生成失败")}</h2>
   <p>{value.readyCount?active?uiText("其余内容正在整理，离开此页也会继续。"):uiText("已整理 {v0} 道练习题，可随时查看原资料。", {v0: String(value.readyCount)}):active?value.queue?uiText("空闲后会自动继续，已有进度会保留。"):uiText("{v0}，无需留在此页等待。", {v0: String(progress.status.message)}):uiText("本次未能生成可练习题，原资料与进度已保留。")}</p></>}
   {active&&!hideProgress&&!value.queue&&<div className="mt-6 text-left"><ProcessingProgress key={value.id} percent={progress.percent} status={progress.status}/></div>}
   {learnable&&<div className="preparation-actions"><a className="study-button preparation-primary" href={value.learnHref}>{uiText("开始学习")}<Icon name="arrow"/></a>{review&&<div className="preparation-quality-actions"><a className="study-text-link preparation-review-link" href={review}>{uiText("题目管理")}</a><ContinueGeneration value={value}/></div>}</div>}
   {!learnable&&value.readable&&isEnergyShortage(value.errorCode)&&<div className="preparation-actions"><a className="study-button" href={`${value.learnHref}${value.learnHref.includes('?')?'&':'?'}view=source`}>{uiText("查看已处理资料")}</a></div>}
   {value.pendingCount>0&&<small className="preparation-review-note">{uiText("另有")}{value.pendingCount} {uiText("道题待处理。")}</small>}
   {(emptyOutcome||['failed','paused','partial'].includes(value.state))&&<AiDegradedState code={value.errorCode??undefined} title={parseFailed?undefined:reason?.title} detail={parseFailed?processingState({type:'document.parse',state:'failed',error_code:value.errorCode??undefined}).message:value.errorCode==='unsupported_job_type'?'出题服务未就绪，任务尚未开始生成。请稍后重试，原资料已保留。':reason?.detail} savedCount={value.readyCount}>{onRetry&&value.canRetry!==false&&value.errorCode!=='document_parse_recovery_unconfirmed'&&reason?.kind!=='content'&&reason?.kind!=='quality'&&reason?.kind!=='safety'&&(value.state!=='partial'||value.chapters.some(c=>['failed','paused'].includes(c.state)))&&<button type="button" className="study-text-link min-h-11" onClick={onRetry}>{parseFailed?uiText("重新解析资料"):value.state==='paused'?uiText("继续处理"):emptyOutcome?reason?.kind==='publish'?uiText("重试保存题目"):uiText("重试生成题目"):uiText("重试未完成内容")}</button>}</AiDegradedState>}
  </div>
  {value.parseCoverage&&!value.parseCoverage.complete&&<p className="preparation-partial-note" role="status">{coverageNotice(value.parseCoverage)}</p>}
  {value.chapterCoverage&&value.chapterCoverage.candidate>0&&<p className="preparation-partial-note">{uiText("本次练习覆盖")}{value.chapterCoverage.published}/{value.chapterCoverage.candidate} {uiText("个内容部分。")}</p>}
  <OriginalInventory value={value}/>
  {value.chapters.length>0&&<section className="preparation-contents"><div><h3>{uiText("学习内容")}</h3>{onAdjust&&<button type="button" className="study-text-link" onClick={onAdjust}>{uiText("调整出题")}</button>}</div><ul>{value.chapters.map((chapter,index)=><li key={index}><span>{chapter.title}</span><span>{chapter.count>0?uiText("{v0} 题", {v0: String(chapter.count)}) :labels[chapter.state]}</span></li>)}</ul></section>}
  <p className="preparation-saved"><Icon name="check"/>{uiText("已保存到“我的资料”")}</p>
 </>;
}

export function EmptyOriginalResult({value,onChooseAnother,onPurposeChanged}:{value:PreparationView;onChooseAnother?:()=>void;onPurposeChanged?:(next:PreparationView)=>void}){
 const uiText = useUiText();

 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function convert(){
  if(busy)return;setBusy(true);setError('');
  try{const next=await preparationRequest(value.workspaceId,value.documentVersionId,{documentVersionId:value.documentVersionId,useMaterial:true});
   if(onPurposeChanged)onPurposeChanged(next);else window.dispatchEvent(new Event('sushua:learning-updated'));
  }catch(cause){setError(cause instanceof Error?cause.message:'暂时未能更改用途，请重试。');}finally{setBusy(false);}
 }
 return <section className="preparation-outcome" aria-label={uiText("原题提取结果")}><h2>{uiText("未提取到原题")}</h2><p>{uiText("已保留原文件。你可以换一份题库，或根据这份内容生成新题。")}</p>
  {value.parseCoverage&&!value.parseCoverage.complete&&<p>{coverageNotice(value.parseCoverage)}</p>}
  <div className="preparation-actions"><button className="study-button" disabled={busy} onClick={()=>void convert()}>{busy?uiText("正在切换…"):uiText("改用资料解析")}</button>{onChooseAnother?<button className="study-text-link" disabled={busy} onClick={onChooseAnother}>{uiText("重新选择文件")}</button>:<a className="study-text-link" href="/upload?mode=questions">{uiText("重新选择文件")}</a>}</div>{error&&<p role="alert">{uiText.error(error)}</p>}
 </section>;
}
function OriginalPreparation({value,onRetry,compact=false}:{value:PreparationView;onRetry?:()=>void;compact?:boolean}){
 const uiText = useUiText();

 const active=['waiting','running'].includes(value.state);
 const canRetry=!active&&!!onRetry&&!!value.errorCode&&!['original_structure_review_required','original_answers_outcome_unknown'].includes(value.errorCode)&&!isEnergyShortage(value.errorCode);
 return <section className="preparation-complete" data-partial-energy={isEnergyShortage(value.errorCode)||undefined} aria-label={uiText("原题提取结果")}>
  <div className="preparation-complete-main"><div className="preparation-complete-summary" role="status"><div><h2>{value.readyCount?uiText("{v0} 道原题已准备好", {v0: String(value.readyCount)}):active?uiText("正在准备原题"):uiText("未能提取可练习的原题")}</h2><p>{active?(value.readyCount?uiText("可以先开始练习，其余内容在后台继续整理。"):uiText("正在整理题目和参考答案，完成后即可练习。")):value.readyCount?(value.state==='complete'?uiText("原资料和题目已保存。"):uiText("原资料和已准备的题目已保存，部分题目尚未加入练习。")):value.errorCode==='original_structure_review_required'?uiText("部分内容未能完整识别，原文件已保存。"):uiText("原文件已保存，可先查看原资料。")}</p></div></div>{value.readyCount>0&&!compact&&<a className="study-button preparation-start" href={learningHref({kind:'practice',workspaceId:value.workspaceId,documentVersionId:value.documentVersionId})}>{uiText("开始学习")}<Icon name="arrow"/></a>}</div>
  <PartialEnergyNotice value={value}/>
  {value.errorCode==='original_answers_outcome_unknown'&&<p role="status">{uiText("部分答案处理结果尚未确认，已保存原资料与现有成果。")}</p>}
  {active&&<p className="generation-progress-help" role="status">{uiText("进度会自动保存，无需留在此页等待。")}</p>}
  <OriginalInventory value={value} onRetry={canRetry?onRetry:undefined}/>
  {!compact&&<div className="preparation-result-tools">{value.readyCount>0&&<a className="study-text-link" href={managementHref(value.workspaceId,value.documentVersionId,value.learnHref)}>{uiText("题目管理")}</a>}<a className="study-secondary-link" href={`/learn/${value.workspaceId}?document=${value.documentVersionId}&view=source`}>{uiText("查看原资料")}</a></div>}
 </section>;
}

function ReadyPreparation({value,reviewHref,onAdjust}:{value:PreparationView;reviewHref:string|null;onAdjust?:()=>void}){
 const uiText = useUiText();

 const showDistribution=value.chapters.length>1||value.chapters.some(chapter=>!/^第\s*\d+\s*页起$/.test(chapter.title));
 const sourceHref=`${value.learnHref}${value.learnHref.includes('?')?'&':'?'}view=source`;
 const showExtra=value.generationIntent==='round'&&value.pageCount>=8||value.state==='partial'||!!value.parseCoverage&&!value.parseCoverage.complete||!!value.chapterCoverage&&value.chapterCoverage.candidate>0||!!value.originalInventory?.length||!!reviewHref||showDistribution||value.readable||!!onAdjust;
 return <section className="preparation-complete" data-partial-energy={isEnergyShortage(value.errorCode)||undefined} aria-label={uiText("资料整理结果")}>
  <div className="preparation-complete-main">
   <div className="preparation-complete-summary" role="status">
    <span className="preparation-complete-icon" aria-hidden="true"><Icon name="check"/></span>
    <div><h2>{value.isContinuation?uiText("本次新增 {v0} 道练习题", {v0: String(value.roundReadyCount??0)}):uiText("已生成 {v0} 道练习题", {v0: String(value.readyCount)})}</h2><p>{isEnergyShortage(value.errorCode)?uiText("已保存，随时可以开始练习"):uiText("已保存到“我的资料”，随时可以继续学习。")}</p></div>
   </div>
   <a className="study-button preparation-start" href={learningHref({kind:'practice',workspaceId:value.workspaceId,documentVersionId:value.documentVersionId})}>{uiText("开始学习")}<Icon name="arrow"/></a>
  </div>
  <PartialEnergyNotice value={value}/>
  {showExtra&&<details className="preparation-extra">
   <summary><span>{uiText("本次准备详情")}</span><Icon name="chevron"/></summary>
   <div className="preparation-extra-content">
    {value.generationIntent==='round'&&value.pageCount>=8&&<p className="preparation-partial-note">{uiText("这是按资料抽样生成的练习，原文已保留，可随时再出。")}</p>}
    {value.parseCoverage&&!value.parseCoverage.complete&&<p className="preparation-partial-note" role="status">{coverageNotice(value.parseCoverage)}</p>}
    {value.chapterCoverage&&value.chapterCoverage.candidate>0&&<p className="preparation-partial-note">{uiText("本次练习覆盖")}{value.chapterCoverage.published}/{value.chapterCoverage.candidate} {uiText("个内容部分。")}</p>}
    <OriginalInventory value={value}/>
    {reviewHref&&<div className="preparation-quality-row"><div className="preparation-quality-actions"><a className="study-text-link" href={reviewHref}>{uiText("题目管理")}</a><ContinueGeneration value={value}/></div></div>}
    {(showDistribution||value.readable||onAdjust)&&<div className="preparation-complete-footer">
     {showDistribution&&<details className="preparation-distribution"><summary>{uiText("查看题目分布")}<span>{value.chapters.length} {uiText("个部分")}</span><Icon name="chevron"/></summary><ul>{value.chapters.map((chapter,index)=><li key={index}><span>{chapter.title}</span><span>{chapter.count} {uiText("题")}</span></li>)}</ul></details>}
     <div className="preparation-result-tools">{value.readable&&<a className="study-secondary-link" href={sourceHref}><Icon name="file"/>{uiText("查看原资料")}</a>}{onAdjust&&<button type="button" className="study-secondary-link" onClick={onAdjust}>{uiText("调整出题")}</button>}</div>
    </div>}
   </div>
  </details>}
 </section>;
}

/** Stage checkpoints; elapsed movement is explicitly an estimate, never completed work. */
type ProgressText=(source:string,values?:Record<string,string|number>)=>string;
const sourceProgressText:ProgressText=(source,values)=>source.replace(/\{(\w+)\}/g,(match,key)=>values?.[key]===undefined?match:String(values[key]));
export function preparationProgress(value:PreparationView,text:ProgressText=sourceProgressText){
 const completed=value.chapters.filter(c=>['complete','partial','failed'].includes(c.state)).length;
 const queued=['rate_limited','ai_queued'].includes(value.errorCode??'');
 const reading=value.state==='waiting'&&value.documentStatus!==undefined&&value.documentStatus!=='ready';
 const firstUseful=reading&&value.readable&&value.pageCount>=1&&value.chapters.length===0;
 const originals=value.documentKind==='questions';
 const bankMessage=reading?text('正在读取资料内容，完成后提取原题…'):value.state==='waiting'?text('正在提取原题…'):text('正在补全原题答案 · 可练习 {v0} 道',{v0:value.readyCount});

 return {processedBatches:completed,percent:firstUseful?Math.max(20,Math.min(80,20+value.pageCount)):value.state==='waiting'?10:value.chapters.length?35+60*completed/value.chapters.length:35,
  status:{state:'processing' as const,waiting:queued,firstUsefulPages:firstUseful?value.pageCount:undefined,message:queued?text(originals?'正在等待答案处理，轮到后自动继续…':'正在等待出题服务，轮到后自动继续…'):originals?bankMessage:firstUseful?text('已读出前 {v0} 页，其余页面继续解析…',{v0:value.pageCount}):reading?text('正在读取资料内容，完成后自动开始出题…'):value.state==='waiting'?text('正在安排练习题…'):text('{v0} · 已完成 {v1} 道',{v0:text(value.generationPhase==='checking'?'正在整理练习题':value.refillAttempts?'正在补充题目':'正在生成题目'),v1:value.readyCount})}};
}

function OriginalInventory({value,onRetry}:{value:PreparationView;onRetry?:()=>void}){
 const uiText = useUiText();

 const items=value.originalInventory;if(!items?.length)return null;
 const labels={imported:'可练习',review:'暂未加入练习',pending:'整理中',failed:'暂未加入练习'};
 return <details className="preparation-distribution my-5">
  <summary>{uiText("整理详情")}<span>{items.length} {uiText("道原题")}</span><Icon name="chevron"/></summary>
  <p className="my-3 text-sm">{items.filter(q=>q.state==='imported').length} {uiText("道可练习 ·")}{items.filter(q=>q.state!=='imported').length} {uiText("道尚未加入练习。已识别题目和原资料均已保留。")}</p>
  <ol className="max-h-96 space-y-3 overflow-y-auto p-1" aria-label={uiText("原题导入清单")}>{items.map(q=><li key={q.ordinal} className="border-b border-current/10 pb-3">
   <div className="flex justify-between gap-3"><span>{uiText("原题")}{q.number??q.ordinal+1} {uiText("· 第")}{q.pages.join('、')} {uiText("页")}</span><span>{labels[q.state]}</span></div>
   <p className="my-1 whitespace-pre-wrap text-sm">{originalDisplayText(q.stem)}</p>
   {q.questionVersionId&&<a className="study-text-link inline-flex min-h-11 items-center" href={`/question-review/${q.questionVersionId}?returnTo=${encodeURIComponent(value.learnHref)}`}>{uiText("查看题目与来源")}</a>}
   {q.issue&&<p className="text-sm">{q.issue==='source_answer_conflict'?uiText("原资料中的答案存在冲突，本题暂未加入练习。"):q.issue==='embedded_visual_unavailable'?uiText("本题中的图形或公式未能完整识别，请查看原资料。"):uiText("本题仍缺少完整的题目或答案信息，暂未加入练习。")}</p>}
  </li>)}</ol>{onRetry&&<button type="button" className="study-text-link min-h-11" onClick={onRetry}>{uiText("继续整理剩余内容")}</button>}
 </details>;
}

function DocumentKindChoice({value}:{value:PreparationView}){
 const uiText = useUiText();

 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function choose(documentKind:'questions'|'material'){
  setBusy(true);setError('');try{await preparationRequest(value.workspaceId,value.documentVersionId,{documentVersionId:value.documentVersionId,documentKind});window.location.reload();}catch{setError('暂时未能保存，请重试。');setBusy(false);}
 }
 return <section className="preparation-outcome"><h2>{uiText("需要确认资料用途")}</h2><p>{uiText("这份内容可能包含未完整识别的原题，请选择本次用途。")}</p><div className="preparation-actions"><button className="study-button" disabled={busy} onClick={()=>void choose('questions')}>{uiText("提取原题")}</button><button className="study-button secondary" disabled={busy} onClick={()=>void choose('material')}>{uiText("根据资料出题")}</button></div>{error&&<p role="status">{uiText("暂未完成，可稍后再试。")}</p>}</section>;
}

export function generationOutcomeReason(code:string|null|undefined,readyCount?:number):{kind:'content'|'publish'|'budget'|'quality'|'review'|'safety';title:string;detail:string}|undefined{
 if(isEnergyShortage(code))return {kind:'budget',title:'体力不足，未完整处理',detail:'已有成果已保存，补充体力后可继续剩余内容。'};
 if(['safety_refusal','question_generation_safety_refusal','original_answers_safety_refusal'].includes(code??''))return {kind:'safety',title:'资料中存在不合规内容',detail:readyCount===0?'因此本次未能生成题目。请调整资料内容后重新上传。':'因此其余题目未能生成。已就绪的题目仍可以继续学习。'};
 if(['question_generation_unavailable','unsupported_job_type'].includes(code??''))return {kind:'review',title:'出题服务未就绪',detail:'当前环境尚未配置出题模型。原资料已保留，配置后可重新生成。'};
 if(['timeout','question_generation_timeout','question_generation_network','network','offline','question_generation_provider_failed'].includes(code??''))return {kind:'review',title:'剩余题目暂未生成',detail:code?.includes('timeout')?'这次没有及时收到 AI 回复，可以稍后重试。':readyCount===0?'出题服务暂时无法连接，暂未生成可练习的题目。可稍后重试。':'出题服务暂时无法连接，已有题目已保存，可稍后继续。'};
 if(['independent_answer_unavailable','independent_audit_failed','independent_usage_unavailable','model_budget_unavailable'].includes(code??''))return {kind:'review',title:'剩余题目的复核暂时未完成',detail:'已经就绪的题目可以正常练习。后续处理已暂停，可继续处理剩余内容。'};
 if(['insufficient_grounding','question_generation_insufficient_grounding','content_insufficient','candidate_exhausted'].includes(code??''))return {kind:'content',title:'资料依据不足',detail:'短资料也可以出题，但当前可用内容不足以支撑更多不同题目。可补充定义、条件或例子后再生成。'};
 if(code==='question_generation_publish_failed')return {kind:'publish',title:'题目保存未完成',detail:'已生成的题目已保留，重试即可继续保存。'};
 if(/budget|quota/.test(code??''))return {kind:'budget',title:'本次出题预算不足',detail:readyCount===0?'本次预算不足，暂未生成可练习的题目。可稍后重试。':'本次预算不足，已停止后续生成。已有题目已保留，可先开始学习。'};
 if(['question_generation_validation_failed','invalid_output','generation_attempts_exhausted','quality_filtered'].includes(code??''))return readyCount===0?{kind:'quality',title:'本次题目未通过质量检查',detail:'暂时没有可练习的题目。可补充更清晰、完整的资料后重新生成。'}:{kind:'quality',title:'部分题目暂不可用',detail:'可先练习已经准备好的题目，也可以补充更明确的资料后再试。'};
}

export function PreparationGenerating({value,compact=false,hideQueueNotice=false}:{value:PreparationView;compact?:boolean;hideQueueNotice?:boolean}){
 const uiText = useUiText();

 const ready=value.isContinuation?value.roundReadyCount??0:value.readyCount,target=Math.max(1,value.isContinuation?value.roundTargetCount??value.targetCount:value.targetCount),phase=value.queue?'等待空闲后继续':value.generationPhase==='checking'?'正在整理练习题':'正在生成练习题';
 const firstQuestion=ready===0;
 const [elapsed,setElapsed]=useState(0);
 useEffect(()=>{const start=Date.now();const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-start)/1000)),1000);return()=>clearInterval(timer);},[value.id]);
 if(value.documentKind==='questions')return <OriginalPreparation value={value} compact={compact}/>;
 return <section className={`preparation-generating${compact?' preparation-generating-compact':''}`} aria-label={uiText("出题进度")}>
  {!compact&&value.readyCount>0&&<div className="preparation-complete-main"><div className="preparation-complete-summary"><div><h2>{value.readyCount?uiText("{v0} 道练习题已就绪", {v0: String(value.readyCount)}):firstQuestion?uiText("正在准备第一道题"):uiText("正在准备练习题")}</h2><p>{value.readyCount?uiText("可以先开始练习，后续题目会自动加入。"):firstQuestion?uiText("第一道题出来后即可开始练习。"):uiText("题目准备好后即可开始练习。")}</p></div></div>{value.readyCount>0&&<a className="study-button preparation-start" href={learningHref({kind:'practice',workspaceId:value.workspaceId,documentVersionId:value.documentVersionId})}>{uiText("开始学习")}<Icon name="arrow"/></a>}</div>}
  <PartialEnergyNotice value={value}/>
  {value.queue?(!hideQueueNotice&&<QueueNotice queue={value.queue}/>):<AiActivity variant={firstQuestion&&!compact?'content':'inline'} state={value.queue?'queued':'running'} label={firstQuestion&&!value.queue&&value.generationPhase!=='checking'?uiText("正在生成第一道练习题"):phase} detail={compact?'新题会自动加入，当前作答不受影响。':firstQuestion?'第一道题出来后即可开始练习。':'进度和题目会自动保存，可稍后回来查看。'} facts={<>{!firstQuestion&&<span>{uiText('已就绪 {v0} 道 · 目标 {v1} 道',{v0:ready,v1:target})}</span>}<span aria-hidden="true">{!firstQuestion?' · ':''}{elapsed<60?uiText('已等待 {v0} 秒',{v0:elapsed}):uiText('已等待 {v0} 分 {v1} 秒',{v0:Math.floor(elapsed/60),v1:elapsed%60})}</span></>} skeleton={firstQuestion&&!compact}/>}
  {!compact&&value.parseCoverage&&!value.parseCoverage.complete&&<p className="preparation-partial-note">{coverageNotice(value.parseCoverage)}</p>}
 </section>;
}
