'use client';
import {useUiText} from '@/i18n/text';

import React,{useId} from 'react';
import {QUESTION_MODE_OPTIONS,type QuestionMode} from './question-mode';
export function QuestionModeSelect({value,onChange,disabled=false}:{value:QuestionMode;onChange:(value:QuestionMode)=>void;disabled?:boolean}){
 const uiText = useUiText();

 const name=useId();
 return <fieldset className="generation-difficulty" disabled={disabled}><legend>{uiText("题型")}</legend><div className="difficulty-options">{QUESTION_MODE_OPTIONS.map(option=><label key={option.value}><input type="radio" name={name} value={option.value} checked={value===option.value} onChange={()=>onChange(option.value)}/><span>{uiText(option.label)}</span></label>)}</div></fieldset>;
}
