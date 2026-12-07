'use client';
import {useUiText} from '@/i18n/text';

import {NoteSettingsPanel} from '../courses/note-settings-panel';
import {DEFAULT_NOTE_SETTINGS} from '../courses/progressive-model';
import {QuestionModeSelect} from '../learning/question-mode-select';
import React,{useId} from 'react';
import {ChevronDown} from 'lucide-react';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Input} from '@/components/ui/input';
import {Field,FieldLabel,FieldGroup,FieldSet,FieldLegend} from '@/components/ui/field';
import {DifficultySelect} from '../generation/difficulty-select';
import {GenerationSettingsSelect} from '../learning/generation-intent-select';
import {generationOverview} from '../learning/generation-intent';
import type {CourseSummary} from '../courses/library';
import type {UploadPreparationSettings,UploadPurpose} from './upload-purpose';
export function ImportDestination({courses,value,title,disabled,onChange,onTitle,error}:{courses:CourseSummary[];value:string;title:string;disabled:boolean;onChange:(value:string)=>void;onTitle:(value:string)=>void;error?:string}){
 const uiText = useUiText();

 return <FieldGroup className="unified-import-destination">
  <Field data-disabled={disabled} data-invalid={!!error&&value!=='new'}>
   <FieldLabel htmlFor="import-course">{uiText("导入到课程")}</FieldLabel>
   <Select value={value||'none'} disabled={disabled} onValueChange={next=>onChange(next==='none'?'':next)}>
    <SelectTrigger id="import-course" aria-invalid={!!error&&value!=='new'} aria-describedby={error?'import-destination-error':undefined}><SelectValue placeholder={uiText("请选择课程")}/></SelectTrigger>
    <SelectContent><SelectGroup><SelectItem value="none">{uiText("请选择课程")}</SelectItem>{courses.map(c=><SelectItem key={c.id} value={c.id}>{c.title}{c.archived?uiText("（已归档）"):''}</SelectItem>)}<SelectItem value="new">{uiText("＋ 新建课程")}</SelectItem></SelectGroup></SelectContent>
   </Select>
  </Field>
  {value==='new'&&<Field data-disabled={disabled} data-invalid={!!error}><FieldLabel htmlFor="import-course-title">{uiText("新课程名称")}</FieldLabel><Input id="import-course-title" aria-invalid={!!error} aria-describedby={error?'import-destination-error':undefined} value={title} onChange={e=>onTitle(e.target.value)} maxLength={80} placeholder={uiText("例如：高等数学")} disabled={disabled}/></Field>}
  {error&&<p id="import-destination-error" className="unified-import-error" role="alert">{uiText.error(error)}</p>}
 </FieldGroup>;
}
export function ImportSettings({purpose,settings,disabled,onPurpose,onSettings,enhancedRecognition=false,onEnhancedRecognition,documentOutputs=true}:{purpose:UploadPurpose;settings:UploadPreparationSettings;disabled:boolean;onPurpose:(purpose:UploadPurpose)=>void;onSettings:(settings:UploadPreparationSettings)=>void;enhancedRecognition?:boolean;onEnhancedRecognition?:(enabled:boolean)=>void;documentOutputs?:boolean}){
 const uiText = useUiText();

 const outputId=useId();
 const generateQuestions=documentOutputs&&settings.generateQuestions!==false,generateNotes=documentOutputs&&settings.generateNotes===true;
 const outputOptions=[{value:'questions',label:'练习题'},{value:'notes',label:'总结笔记'}] as const;
 const emptyOutputs=purpose==='material'&&documentOutputs&&!generateQuestions&&!generateNotes;
 const strategy=settings.strategy??'coverage',intent=settings.intent??'round',count=settings.count??(intent==='count'?0:10),difficulty=settings.difficulty??3;
 return <div className="unified-import-settings"><fieldset disabled={disabled}><legend>{uiText("这份资料用于")}</legend><div className="unified-import-purpose">{(['material','questions'] as const).map(p=><label key={p} data-selected={purpose===p}><input type="radio" name="upload-purpose" value={p} checked={purpose===p} onChange={()=>onPurpose(p)}/><span><strong>{p==='material'?uiText("整理学习资料"):uiText("提取已有题目")}</strong></span></label>)}</div></fieldset>
 {(purpose==='material'&&documentOutputs||onEnhancedRecognition)&&<div className="unified-import-options-row">
 {purpose==='material'&&documentOutputs&&<FieldSet className="unified-import-outputs" disabled={disabled} aria-invalid={emptyOutputs} aria-describedby={emptyOutputs?`${outputId}-hint`:undefined}><FieldLegend>{uiText("生成内容")}</FieldLegend><div className="unified-import-output-options">{outputOptions.map(option=><label key={option.value} data-selected={option.value==='questions'?generateQuestions:generateNotes}><input type="checkbox" name={`${outputId}-${option.value}`} value={option.value} checked={option.value==='questions'?generateQuestions:generateNotes} disabled={disabled} onChange={event=>onSettings({...settings,...(option.value==='questions'?{generateQuestions:event.target.checked}:{generateNotes:event.target.checked})})}/><span>{uiText(option.label)}</span></label>)}</div>{emptyOutputs&&<p id={`${outputId}-hint`} className="import-output-required" role="status">{uiText("请选择至少一项")}</p>}</FieldSet>}
 {onEnhancedRecognition&&<label className="unified-import-enhanced" data-selected={enhancedRecognition}><input type="checkbox" name="enhanced-recognition" checked={enhancedRecognition} disabled={disabled} onChange={event=>onEnhancedRecognition(event.target.checked)}/><span><strong>{uiText("增强识别")}</strong><small>{uiText("推荐手写文档使用")}</small></span></label>}
 </div>}
 {purpose==='material'&&generateQuestions&&<details><summary><strong>{uiText("出题设置")}</strong><span>{generationOverview(strategy,intent,count,difficulty,settings.questionMode??'auto',uiText)}</span><ChevronDown size={16} aria-hidden="true"/></summary><div className="unified-import-settings-body">
 <QuestionModeSelect value={settings.questionMode??'auto'} onChange={questionMode=>onSettings({...settings,questionMode})} disabled={disabled}/><GenerationSettingsSelect strategy={strategy} intent={intent} count={count} onStrategyChange={strategy=>onSettings({...settings,strategy})} onIntentChange={intent=>onSettings({...settings,intent})} onCountChange={count=>onSettings({...settings,count})} disabled={disabled}/><DifficultySelect value={difficulty} onChange={difficulty=>onSettings({...settings,difficulty})} disabled={disabled}/>
 </div></details>}{purpose==='material'&&generateNotes&&<NoteSettingsPanel sourceKind="document" courseId="" initial={settings.noteSettings??DEFAULT_NOTE_SETTINGS} onChange={noteSettings=>onSettings({...settings,noteSettings})}/>}</div>;
}
