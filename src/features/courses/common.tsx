'use client';
import {useUiText} from '@/i18n/text';

import {EnergyRecoveryLink} from '@/features/energy/client';
import React from 'react';import {Alert,AlertDescription} from '@/components/ui/alert';import {Skeleton} from '@/components/ui/skeleton';
import {AlertCircle,RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {learningIssueMessage} from '@/features/ai/learning-issue';
export function CourseError({message,code}:{message:string;code?:string}){const uiText=useUiText(),visible=learningIssueMessage(message,code);return visible?<Alert variant="destructive" role="alert"><AlertDescription>{uiText.error(visible,code)}<EnergyRecoveryLink code={code}/></AlertDescription></Alert>:null;}
/** Read failures keep their retry in one surface; form and save errors retain CourseError. */
export function CourseReadRecovery({message,onRetry,fallback}:{message:string;onRetry:()=>Promise<unknown>;fallback?:React.ReactNode}){
 const uiText = useUiText();

 const [pending,setPending]=React.useState(false),[failure,setFailure]=React.useState('');
 const running=React.useRef(false);
 async function retry(){if(running.current)return;running.current=true;setPending(true);setFailure('');try{await onRetry();}catch(error){setFailure(error instanceof Error?error.message:'暂时无法读取，请重试。');}finally{running.current=false;setPending(false);}}
 if(!message&&!pending&&!failure)return fallback??null;
 const visible=learningIssueMessage(failure||message);
 if(!visible&&!pending)return <Button variant="ghost" onClick={()=>void retry()}>{uiText("重新加载")}</Button>;
 return <Alert className="course-read-recovery" aria-busy={pending} aria-live="polite"><AlertCircle aria-hidden="true"/><AlertDescription><p>{uiText.error(failure||message)||(pending?uiText("正在重新读取…"):'')}</p><Button variant="outline" disabled={pending} onClick={()=>void retry()}><RefreshCw data-icon="inline-start" className={pending?'animate-spin':undefined}/>{pending?uiText("正在重试…"):uiText("重新加载")}</Button></AlertDescription></Alert>;
}
export function CourseLoading({label='正在读取课程'}:{label?:string}){const uiText=useUiText();return <div className="v2-loading" role="status" aria-label={uiText(label)}><Skeleton className="h-8 w-48"/><Skeleton className="h-40 w-full"/><Skeleton className="h-40 w-full"/></div>;}
export function SectionHeading({title,description,action}:{title:string;description?:string;action?:React.ReactNode}){return <div className="v2-heading"><div><h1>{title}</h1>{description&&<p>{description}</p>}</div>{action}</div>;}
