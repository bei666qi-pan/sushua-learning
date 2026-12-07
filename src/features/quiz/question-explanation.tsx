
import {useUiText} from '@/i18n/text';
import React from 'react';
import type {StudyQuestionData} from './study-model';
export function QuestionExplanation({question,className,prefix=false}:{question:StudyQuestionData;className?:string;prefix?:boolean}){
 const uiText = useUiText();

 const source=question.attribution;
 return <>{question.explanation&&<p className={className}>{prefix?uiText("解析："):''}{question.explanation}</p>}{source&&<details className="mt-2 text-xs text-ink-soft"><summary className="inline-flex min-h-11 cursor-pointer items-center text-pine">{uiText("来源与许可")}</summary><div className="space-y-1 break-words pb-2"><p>{source.name}</p>{source.originalUrl&&<a href={source.originalUrl} target="_blank" rel="noopener noreferrer" className="block text-pine underline">{uiText("查看原始资料")}</a>}<a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-pine underline">{uiText("查看完整来源与许可")}</a><p>{uiText(source.note)}</p></div></details>}</>;
}
