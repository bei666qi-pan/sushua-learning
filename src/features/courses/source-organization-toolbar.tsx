'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {Sparkles,LoaderCircle} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {AiActivity} from '@/components/ui/ai-activity';
import {cn} from '@/lib/utils';

export type SourceOrganizationToolbarProps={hasOrganized:boolean;original:boolean;onOriginalChange:(original:boolean)=>void;onOrganize:()=>void;disabled?:boolean;activity?:'submitting'|'running';compact?:boolean};

/** Shared reading controls; each source keeps its own chapter or recording boundaries. */
export function SourceOrganizationToolbar({hasOrganized,original,onOriginalChange,onOrganize,disabled=false,activity,compact=false}:SourceOrganizationToolbarProps){
 const uiText = useUiText();

 return <div className={cn('source-organization-toolbar',compact&&'is-compact')}>
  {hasOrganized?<div className="source-version-switch" role="group" aria-label={uiText("原文版本")}><Button variant="ghost" aria-pressed={!original} onClick={()=>onOriginalChange(false)}>{uiText("整理版")}</Button><Button variant="ghost" aria-pressed={original} onClick={()=>onOriginalChange(true)}>{uiText("原始内容")}</Button></div>:!compact&&<span className="source-current-view">{uiText("原始内容")}</span>}
  <div className="source-organization-actions">{activity&&!compact&&<AiActivity variant="compact" label={activity==='submitting'?uiText("正在提交"):uiText("正在整理")}/>}<Button className="source-organize-button" variant={compact?'ghost':'outline'} disabled={disabled||activity==='submitting'||compact&&!!activity} onClick={onOrganize}>{compact&&activity?<LoaderCircle className="transcript-organizing-spinner" size={16}/>:<Sparkles size={16}/>} {compact?(activity?uiText("正在整理"):uiText("AI 整理")):uiText("整理原文")}</Button></div>
 </div>;
}
