'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import {ENERGY_MESSAGES} from '@/features/energy/model';
import {EnergyRecoveryLink} from '@/features/energy/client';
import React,{useEffect} from 'react';
import {reportAiFallback} from '@/features/operations/client';
import {StudyMascot} from './study-mascot';
import {learningIssueMessage} from '@/features/ai/learning-issue';
export type AiFallbackKind='queued'|'busy'|'quota'|'offline'|'timeout'|'disabled'|'review'|'access'|'unavailable';
export function aiFallbackKind(code?:string,queued=false):AiFallbackKind{
 if(queued)return 'queued';
 if(/^(energy_insufficient|energy_confirmation_required|budget_exceeded|quota_exceeded|insufficient_quota|teacher_budget_exceeded|ai_budget_exceeded|model_budget_exceeded)$/.test(code??''))return 'quota';
 if(/^(rate_limited|teacher_rate_limited|tutor_rate_limited|concurrency_limited)$/.test(code??''))return 'busy';
 if(code==='network'||code==='offline')return 'offline';
 if(code==='timeout'||code==='teacher_timeout')return 'timeout';
 if(code==='ai_disabled')return 'disabled';
 if(/^(account_banned|authentication_required|authentication|ai_consent_required|tutor_identity_changed)$/.test(code??''))return 'access';
 if(/^(invalid_output|insufficient_grounding|question_generation_insufficient_grounding|safety_refusal|question_generation_validation_failed|tutor_hint_unsafe|tutor_drill_disagreement|tutor_grounding_unconfirmed)$/.test(code??''))return 'review';
 return 'unavailable';
}
const copy:Record<AiFallbackKind,{title:string;body:string}>={
 queued:{title:'小团子正在排队',body:'任务已在队列中，轮到后会继续处理，不用重复提交。'},
 busy:{title:'小团子这会儿有点忙',body:'同时使用 AI 的请求较多，等一会儿再试。'},
 quota:{title:'AI 额度不足，小团子先歇一歇',body:'后续 AI 处理已暂停。额度恢复后，再继续未完成的内容。'},
 offline:{title:'小团子暂时连不上了',body:'请检查网络，再试一次。'},
 timeout:{title:'小团子等得有点久',body:'这次没有及时收到 AI 回复，可以稍后重试。'},
 disabled:{title:'小团子暂时休息中',body:'AI 功能目前已暂停，已有内容仍可查看。'},
 review:{title:'小团子还要再核对一下',body:'这次内容未通过检查，暂不展示。可以重新生成，或先看原资料。'},
 access:{title:'小团子需要确认一下',body:'请确认当前学习身份，再继续。'},
 unavailable:{title:'小团子遇到了一点状况',body:'这次处理没有完成，可以稍后重试。'},
};
export function AiDegradedState({code,queued=false,savedCount,children,detail,title,report=true}:{code?:string;queued?:boolean;savedCount?:number;children?:React.ReactNode;detail?:string;title?:string;report?:boolean}){
 const uiText = useUiText();

 useEffect(()=>{if(report)reportAiFallback(code,'shown',queued);},[code,queued,report]);
 const kind=aiFallbackKind(code,queued),text=copy[kind];
 const localizedTitle=title?uiText.error(title,code):title,localizedDetail=detail?uiText.error(detail,code):detail;
 if(kind==='queued')return <AiActivity variant="content" state="queued" label={localizedTitle??uiText(text.title)} detail={localizedDetail??uiText(text.body)} facts={savedCount?<p>{uiText("已保存")}{savedCount} {uiText("道题，可以先学起来。")}</p>:undefined} actions={children}/>;
 const energyShortage=code==='energy_insufficient'||code==='energy_confirmation_required';
 const uncertain=['question_generation_outcome_unknown','original_answers_outcome_unknown','model_outcome_unknown'].includes(code??'');
 const grounding=['insufficient_grounding','question_generation_insufficient_grounding'].includes(code??'');
 if(uncertain||kind==='review'||!learningIssueMessage(detail??title??'AI',code))return children?<div className="ai-degraded-actions">{children}</div>:null;
 return <div className="ai-degraded" data-kind={kind} role="alert" aria-live="polite"><div className="ai-degraded-mascot"><StudyMascot mood={kind==='busy'?'waiting':kind==='quota'||kind==='disabled'?'tired':'confused'}/></div><div className="ai-degraded-copy"><p className="ai-degraded-title">{localizedTitle??(uncertain?uiText("上次生成结果待确认"):energyShortage?uiText("体力不足"):code==='account_banned'?uiText("账号已停用"):code==='tutor_service_unavailable'?uiText("辅导服务暂不可用"):grounding?uiText("资料依据不足"):uiText(text.title))}</p><p>{localizedDetail??((ENERGY_MESSAGES[code??'']?uiText.error(ENERGY_MESSAGES[code??'']):undefined)??(uncertain?uiText("上次请求尚未确认，暂不重复提交。核对结果后可继续。"):code==='tutor_service_unavailable'?uiText("题目和作答已保留。可以先查看原文，稍后再试。"):grounding?uiText("当前资料没有足够依据生成剩余题目，可以补充资料后再试。"):code==='tutor_grounding_unconfirmed'?uiText("讲解内容未通过核对，暂不展示。请重新生成。"):uiText(text.body)))}</p>{typeof savedCount==='number'&&savedCount>0&&<p className="ai-degraded-saved">{uiText("已保存")}{savedCount} {uiText("道题，可以先学起来。")}</p>}{energyShortage&&<div className="ai-degraded-actions"><EnergyRecoveryLink code={code}/></div>}{children&&<div className="ai-degraded-actions" onClickCapture={e=>{const action=(e.target as HTMLElement).closest('button,a');if(report&&action?.getAttribute('data-ai-fallback-action')!=='view_source'&&action)reportAiFallback(code,'retry_clicked',queued);}}>{children}</div>}</div></div>;
}
