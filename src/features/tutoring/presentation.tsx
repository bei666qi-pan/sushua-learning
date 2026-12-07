'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {AiActivity} from '@/components/ui/ai-activity';
import {TeacherFace} from './teacher-face';

export function TutorCard({title,action,children}:{title:string;loading?:boolean;action?:React.ReactNode;children:React.ReactNode}){
 return <div className="tutor-card"><header className="tutor-card-heading"><span className="tutor-card-title"><TeacherFace size={28}/>{title}</span>{action}</header><div className="tutor-card-body">{children}</div></div>;
}
export function TutorLoading({title,label,standalone=true}:{title:string;label?:string;standalone?:boolean}){
 const uiText=useUiText();

 return <AiActivity variant={standalone?'content':'inline'} label={label??uiText("正在整理{v0}", {v0: String(title)})} skeleton={standalone}/>;
}
export function HintContent({levels,level,pending,onMore,fallback=false}:{fallback?:boolean;levels:string[];level:number;pending:boolean;onMore():void}){
 const uiText = useUiText();

 return <><div className="tutor-hint-steps">{levels.slice(0,level).map((text,index)=><div className="tutor-hint-step ai-section" key={index}><span className="tutor-hint-number" aria-hidden="true">{index+1}</span><div><p className="tutor-hint-caption">{index===0?uiText("💡 先想一想"):uiText("🧭 再进一步")}</p><p className="tutor-hint-copy">{text}</p></div></div>)}</div><div className="tutor-hint-footer"><span>{fallback?uiText("通用学习提示"):uiText("AI 生成 · 提供思路，不揭晓答案")}</span>{level<2&&<button aria-label={uiText("再提示一点")} className="tutor-text-action" disabled={pending} onClick={onMore}>{uiText("再提示一点")}<span aria-hidden="true">→</span></button>}</div></>;
}
export function SectionLabel({tone,children}:{tone:'ok'|'bad'|'pine';children:React.ReactNode}){return <div className="mb-2 flex items-center gap-1.5"><span className={`h-3 w-0.5 rounded-full ${tone==='ok'?'bg-ok':tone==='bad'?'bg-bad':'bg-pine'}`}/><h3 className="text-xs font-medium text-ink-soft"><span aria-hidden="true" className="mr-1.5">{tone==='ok'?'✅':tone==='bad'?'🔍':'💡'}</span>{children}</h3></div>;}

export function lessonLines(text:string){return text.replace(/<br\s*\/?\s*>/gi,'\n').replace(/\\n/g,'\n').replace(/\*\*/g,'').replace(/[;；]\s*(?=[A-H]\s*[：:.、])/g,'\n').replace(/\s+(?=[A-H]\s*[：:、])/g,'\n').split(/\n+/).map(line=>line.trim()).filter(Boolean).flatMap(line=>line.length>100&&!/^[A-H]\s*[：:.、]/.test(line)?line.split(/(?<=。)(?![”’」』])/).filter(Boolean):[line]);}
