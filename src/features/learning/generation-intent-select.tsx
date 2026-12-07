'use client';
import {useUiText} from '@/i18n/text';

import React,{useId} from 'react';
import {COUNT_MAX,COUNT_PRESETS,CUSTOM_COUNT_ERROR,isValidCustomCount,QUANTITY_OPTIONS,type GenerationIntent} from './generation-intent';
import {GENERATION_STRATEGY_OPTIONS,type GenerationStrategy} from './generation-strategy';
export function GenerationSettingsSelect({strategy,intent,count,onStrategyChange,onIntentChange,onCountChange,disabled=false}:{strategy:GenerationStrategy;intent:GenerationIntent;count:number;onStrategyChange:(value:GenerationStrategy)=>void;onIntentChange:(value:GenerationIntent)=>void;onCountChange:(count:number)=>void;disabled?:boolean}){
 const uiText = useUiText();

 const strategyId=useId();
 const quantityId=useId();
 const strategyCopy=GENERATION_STRATEGY_OPTIONS.find(option=>option.value===strategy)?.description;
 const quantityCopy=QUANTITY_OPTIONS.find(option=>option.value===intent)?.description??QUANTITY_OPTIONS[0].description;
 const invalidCount=intent==='count'&&!isValidCustomCount(count);
 return <>
  <fieldset className="generation-difficulty generation-intent" disabled={disabled}>
   <legend>{uiText("出题策略")}</legend>
   <div className="difficulty-options intent-options">{GENERATION_STRATEGY_OPTIONS.map(option=><label key={option.value}><input type="radio" name={strategyId} value={option.value} checked={strategy===option.value} onChange={()=>onStrategyChange(option.value)}/><span>{uiText(option.label)}</span></label>)}</div>
   {strategyCopy&&<p>{uiText(strategyCopy)}</p>}
  </fieldset>
  <fieldset className="generation-difficulty generation-quantity" disabled={disabled}>
   <legend>{uiText("题量")}</legend>
   <div className="difficulty-options quantity-options">{QUANTITY_OPTIONS.map(option=><label key={option.value}><input type="radio" name={quantityId} value={option.value} checked={intent===option.value} onChange={()=>onIntentChange(option.value)}/><span>{uiText(option.label)}</span></label>)}</div>
   {intent==='count'&&<div className="difficulty-options count-options" role="radiogroup" aria-label={uiText("题目数量")}>{COUNT_PRESETS.map(n=><label key={n}><input type="radio" name={`${quantityId}-count`} value={n} checked={count===n} onChange={()=>onCountChange(n)}/><span>{n} {uiText("道")}</span></label>)}</div>}
   {intent==='count'&&<label className="study-field-label" htmlFor={`${quantityId}-custom`}>{uiText("自定义数量")}<input id={`${quantityId}-custom`} type="number" inputMode="numeric" min={1} max={COUNT_MAX} step={1} value={Number.isFinite(count)&&count!==0?count:''} onChange={event=>onCountChange(event.target.value===''?0:Number(event.target.value))} aria-invalid={invalidCount} aria-describedby={`${quantityId}-hint${invalidCount?` ${quantityId}-error`:''}`}/></label>}
   {invalidCount&&<p id={`${quantityId}-error`} role="alert">{uiText(CUSTOM_COUNT_ERROR)}</p>}
   <p id={`${quantityId}-hint`}>{uiText(quantityCopy)}</p>
  </fieldset>
 </>;
}
