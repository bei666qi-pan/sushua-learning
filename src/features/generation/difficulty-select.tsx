
import {useUiText} from '@/i18n/text';
import React,{useId} from 'react';
import {DIFFICULTIES,type GenerationDifficulty} from './difficulty';
export function DifficultySelect({value,onChange,disabled=false,compact=false}:{value:GenerationDifficulty;onChange:(value:GenerationDifficulty)=>void;disabled?:boolean;compact?:boolean}){
 const uiText = useUiText();

 const id=useId();
 return <fieldset className="generation-difficulty" disabled={disabled}><legend>{uiText("内容难度")}</legend><div className="difficulty-options">{DIFFICULTIES.map(option=><label key={option.value} title={uiText(option.description)}><input type="radio" name={id} value={option.value} checked={value===option.value} onChange={()=>onChange(option.value)}/><span>{uiText(option.label)}</span></label>)}</div>{!compact&&<p>{uiText(DIFFICULTIES.find(option=>option.value===value)?.description??'')}</p>}</fieldset>;
}
