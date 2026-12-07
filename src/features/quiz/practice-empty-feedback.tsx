
import {useUiText} from '@/i18n/text';
import React,{useId,useState} from 'react';
import Link from 'next/link';
import {Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/spinner';
import {ListChecks,SlidersHorizontal} from 'lucide-react';
import {WaitingRunner} from '../uploads/waiting-runner';
export function PracticeEmptyFeedback({workspaceId,uploadsEnabled,hasMaterials=false,preparationState,onStart,busy=false,error,preparingOnly=false,ready=false,settings,startLabel,busyLabel,startDisabled=false}:{settings?:React.ReactNode;startLabel?:string;busyLabel?:string;startDisabled?:boolean;workspaceId:string;uploadsEnabled?:boolean;hasMaterials?:boolean;preparationState?:string;onStart?:()=>void;busy?:boolean;error?:string;preparingOnly?:boolean;ready?:boolean}){
 const uiText = useUiText();

 const [settingsOpen,setSettingsOpen]=useState(false),settingsId=useId();
 const preparing=preparationState==='waiting'||preparationState==='running';
 return <div className="practice-entry-region">
  {preparing?<div className="practice-entry practice-entry-waiting"><WaitingRunner skeleton={false} filename="" message={preparingOnly?'正在整理资料':'正在生成题目'} state="processing" readyCount={0} footer={null}/></div>:<section className="practice-start" aria-label={uiText("准备练习")}><div className="practice-start-icon"><ListChecks size={24}/></div><div><h2>{ready?uiText("继续练习"):hasMaterials?uiText("准备练习"):uiText("添加学习资料")}</h2></div>{hasMaterials?<div className="practice-start-actions">{settings&&<Button type="button" variant="ghost" aria-expanded={settingsOpen} aria-controls={settingsId} disabled={busy} onClick={()=>setSettingsOpen(open=>!open)}><SlidersHorizontal/>{settingsOpen?uiText("收起"):uiText("调整")}</Button>}<Button type="button" disabled={busy||!onStart||startDisabled} aria-busy={busy} onClick={onStart}>{busy&&<Spinner aria-hidden="true" role={undefined}/>}<span>{busy?(busyLabel??uiText("正在准备…")):startLabel??(ready?uiText("开始练习"):uiText("生成练习"))}</span></Button></div>:uploadsEnabled?<Button asChild><Link href={`/upload?workspace=${encodeURIComponent(workspaceId)}`}>{uiText("上传资料")}</Link></Button>:null}{settingsOpen&&settings&&<div id={settingsId} className="practice-start-settings review-generation-fields">{settings}</div>}</section>}
  {error&&<p className="practice-entry-error" role="alert">{uiText.error(error)}</p>}
 </div>;
}
