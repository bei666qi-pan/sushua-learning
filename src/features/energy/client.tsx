'use client';
import {useUiText} from '@/i18n/text';
import {useDisplayTimeZone} from '@/i18n/time-zone';

import {learningFetch} from '@/features/auth/learning-session';
import React,{createContext,useContext,useEffect,useState} from 'react';
import Link from 'next/link';
import {ChevronDown,Clock3} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@/components/ui/dialog';
import {Skeleton} from '@/components/ui/skeleton';
import {useResumableRead} from '@/hooks/use-resumable-read';
import type {EnergyKind,EnergySnapshot} from './model';
type LedgerEntry={id:number;kind:string;dailyDelta:number;bonusDelta:number;note:string;createdAt:string};
type Pending={id:string;kind:EnergyKind;points:number;requiredQuantity:number};
type Snapshot=EnergySnapshot&{ledger:LedgerEntry[];pending:Pending[]};
const EnergyContext=createContext<{snapshot?:Snapshot;error:string;reload:()=>void;now:number}>({error:'',reload:()=>{},now:0});
async function readEnergy(signal:AbortSignal):Promise<Snapshot>{
 const response=await learningFetch('/api/v1/energy',{cache:'no-store',credentials:'same-origin',signal});const body=await response.json();
 if(!response.ok)throw Error(body.error?.message??'体力暂时无法读取。');return body.data;
}
export function notifyEnergyChanged(){window.dispatchEvent(new Event('sushua:energy-changed'));}
export function EnergyProvider({children}:{children:React.ReactNode}){
 const [snapshot,setSnapshot]=useState<Snapshot>(),[now,setNow]=useState(0);
 const {error,reload}=useResumableRead(readEnergy,value=>{setSnapshot(value);setNow(Date.parse(value.serverTime));});
 useEffect(()=>{const refresh=()=>reload();window.addEventListener('sushua:energy-changed',refresh);const timer=setInterval(()=>{if(document.visibilityState==='visible')reload();},60000);return()=>{clearInterval(timer);window.removeEventListener('sushua:energy-changed',refresh);};},[reload]);
 useEffect(()=>{if(!snapshot)return;const start=Date.now(),server=Date.parse(snapshot.serverTime);const timer=setInterval(()=>setNow(server+Date.now()-start),1000);return()=>clearInterval(timer);},[snapshot]);
 return <EnergyContext value={{snapshot,error,reload,now}}>{children}</EnergyContext>;
}
export function useEnergy(){return useContext(EnergyContext);}
function currentDaily(s:EnergySnapshot,now:number){return Math.min(s.capacity,s.daily+(s.nextRecoveryAt&&now>=Date.parse(s.nextRecoveryAt)?1+Math.floor((now-Date.parse(s.nextRecoveryAt))/(s.recoverySeconds*1000)):0));}
const ledgerNames:Record<string,string>={usage:'AI 使用',registration:'注册奖励',invitation:'邀请奖励',reserve:'AI 处理',release:'退回体力',adjustment:'管理员调整'};
const kindNames:Record<EnergyKind,string>={chat:'AI 回答',document:'资料整理',audio:'音视频整理',questions:'生成题目',cards:'生成闪卡',speech:'语音合成',image:'学习配图'};
function EnergyRewards({snapshot:s,compact=false,secondary=false}:{snapshot:EnergySnapshot;compact?:boolean;secondary?:boolean}){
 const uiText = useUiText();

 const [message,setMessage]=useState('');
 const guest=s.kind==='guest';
 async function copyInvitation(){
  setMessage('');const url=new URL(`/invite/${s.inviteCode}`,window.location.origin).toString();
  try{await navigator.clipboard.writeText(url);setMessage(uiText('邀请链接已复制'));}catch{setMessage(uiText('邀请链接：{v0}',{v0:url}));}
 }
 const action=guest?<Button variant={secondary?'outline':'default'} asChild><Link href="/login?mode=register&next=%2Faccount%23account-energy">{compact?(s.registrationReward?uiText("注册领 {v0} 体力", {v0: String(s.registrationReward)}):uiText("注册账号")):uiText("注册领取体力")}</Link></Button>:<Button variant={secondary?'outline':'default'} disabled={compact&&s.invitationRemaining===0} onClick={()=>void copyInvitation()}>{compact?(s.invitationRemaining===0?uiText("今日名额已满"):s.invitationReward?uiText("邀请得 {v0} 体力", {v0: String(s.invitationReward)}):uiText("邀请好友")):uiText("复制邀请链接")}</Button>;
 const status=message&&<p className="energy-muted" role="status">{message}</p>;
 if(compact)return <div className="energy-rewards">{action}{status}</div>;
 return <section className="energy-acquire" aria-label={uiText("获取体力")}><div className="energy-acquire-heading"><h3>{guest?uiText("注册账号"):uiText("邀请好友")}</h3><span>{guest?uiText("领取 {v0} 体力", {v0: String(s.registrationReward)}):uiText("双方各得 {v0} 体力", {v0: String(s.invitationReward)})}</span></div>{action}<p className="energy-muted">{guest?uiText("注册后邀请好友，双方各得 {v0} 体力", {v0: String(s.invitationReward)}):s.invitationRemaining>0?uiText("注册成功后到账 · 今日还可奖励 {v0} 位", {v0: String(s.invitationRemaining)}):uiText("今日奖励名额已用完，明日恢复")}</p>{status}</section>;
}
/** A visible recovery action wherever an AI operation runs out of energy. */
export type EnergyResumeWork={source:'course'|'work'|'job';id:string};
export async function resumeEnergyWork(id:string,work:EnergyResumeWork){
 const response=await learningFetch('/api/v1/energy',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'confirm',id,work})});
 const body=await response.json();if(!response.ok)throw Error(body.error?.message??'暂时无法继续。');
 notifyEnergyChanged();window.dispatchEvent(new Event('sushua:learning-updated'));window.dispatchEvent(new Event('sushua:energy-resumed'));
}
export function EnergyRecoveryLink({code,compact=false,requestId,work}:{code?:string;compact?:boolean;requestId?:string;work?:EnergyResumeWork}){
 const uiText = useUiText();

 const {snapshot:s,now}=useEnergy();
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 if(requestId&&work)return <div className="energy-rewards"><Button variant="outline" disabled={busy} onClick={()=>{if(busy)return;setBusy(true);setMessage('');void resumeEnergyWork(requestId,work).catch(e=>setMessage((e as Error).message)).finally(()=>setBusy(false));}}>{busy?uiText("正在继续…"):uiText("继续整理")}</Button>{message&&<span role="status">{message}</span>}<EnergyBar autoOpen={false} compact={compact} label={uiText("查看体力")}/></div>;
 const shortage=code==='energy_insufficient'||code==='energy_confirmation_required';
 if(!shortage&&(!s||s.unlimited||currentDaily(s,now)+s.bonus>0))return null;
 if(s&&shortage)return <div className={`energy-rewards${compact?' energy-recovery-compact':''}`}>{s.kind==='guest'&&<Button variant={compact?'outline':'default'} asChild className="energy-recovery-action"><Link href={`/login?mode=register&next=${encodeURIComponent(typeof window==='undefined'?'/account#account-energy':window.location.pathname+window.location.search)}`}>{s.registrationReward?uiText("注册领取 {v0} 体力", {v0: String(s.registrationReward)}):uiText("注册账号")}</Link></Button>}<EnergyBar autoOpen={false} compact={compact} label={compact?uiText("补充体力继续"):uiText("查看体力并继续")}/></div>;
 return <Button variant={compact?'outline':'default'} asChild className="energy-recovery-action"><Link href={s?.kind==='guest'?`/login?mode=register&next=${encodeURIComponent(typeof window==='undefined'?'/account#account-energy':window.location.pathname+window.location.search)}`:'/account#account-energy'}>{s?.kind==='guest'?uiText("注册领取 {v0} 体力", {v0: String(s.registrationReward)}):s?.kind==='user'?uiText("邀请好友获取体力"):uiText("注册或邀请获取体力")}</Link></Button>;
}
export function EnergyBar({autoOpen=true,label,compact=false}:{autoOpen?:boolean;label?:string;compact?:boolean}={}){
 const uiText = useUiText(), timeZone = useDisplayTimeZone();

 const {snapshot:s,error,reload,now}=useEnergy();const [open,setOpen]=useState(false),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{if(autoOpen&&new URLSearchParams(window.location.search).get('energy')==='1')setOpen(true);},[autoOpen]);
 const daily=s?currentDaily(s,now):0;
 const depleted=!!s&&!s.unlimited&&daily+s.bonus===0;
 const first=s?.nextRecoveryAt?Date.parse(s.nextRecoveryAt):null;
 const next=first&&s?Math.max(1,Math.ceil((first+(now>=first?(Math.floor((now-first)/(s.recoverySeconds*1000))+1)*s.recoverySeconds*1000:0)-now)/60000)):null;
 async function resume(id:string){if(busy)return;setBusy(true);setMessage('');try{const response=await learningFetch('/api/v1/energy',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'confirm',id})});const body=await response.json();if(!response.ok)throw Error(body.error?.message??'暂时无法继续。');setMessage(uiText('已补充体力，任务将继续处理。'));notifyEnergyChanged();window.dispatchEvent(new Event('sushua:learning-updated'));window.dispatchEvent(new Event('sushua:energy-resumed'));reload();}catch(e){setMessage(uiText.error((e as Error).message));}finally{setBusy(false);}}
 return <div className="energy-control"><Button variant={compact?'outline':'ghost'} className={`energy-trigger${compact?' energy-trigger-compact':''}`} data-empty={!label&&depleted||undefined} aria-label={label??uiText("查看体力与邀请奖励")} aria-haspopup="dialog" aria-expanded={open} onClick={()=>{setOpen(true);reload();}}>
  {label?<span>{label}</span>:error?<span>{uiText("体力暂不可用")}</span>:s?<><span className="energy-label">{uiText("体力")}<span>{s.unlimited?uiText("无限"):daily+s.bonus}</span>{depleted&&<small>{uiText("领取")}</small>}</span><progress className="energy-meter" max={s.capacity} value={s.unlimited?s.capacity:daily} aria-label={uiText("日常体力")}/></>:<Skeleton className="h-1 w-24"/>}
 </Button><Dialog open={open} onOpenChange={setOpen}><DialogContent className="energy-dialog"><DialogTitle>{uiText("学习体力")}</DialogTitle><DialogDescription className="sr-only">{uiText("查看体力、恢复时间和邀请奖励。")}</DialogDescription>
  {error?<><p role="alert">{uiText.error(error)}</p><Button variant="outline" onClick={reload}>{uiText("重新读取")}</Button></>:s?<>
   <section className="energy-overview" aria-label={uiText("体力余额")}><div className="energy-balance"><span>{uiText("可用体力")}</span><strong>{s.unlimited?uiText("无限"):daily+s.bonus}</strong></div><dl className="energy-breakdown"><div><dt>{uiText("日常体力")}</dt><dd>{daily}<small> / {s.capacity}</small></dd></div><div><dt>{uiText("奖励体力")}</dt><dd>{s.bonus}</dd></div></dl>
    <details className="energy-recovery"><summary><span><Clock3 aria-hidden="true"/>{s.unlimited?uiText("当前不限制体力"):daily>=s.capacity?uiText("日常体力已满"):uiText("约 {v0} 分钟后恢复 1 点", {v0: String(next??Math.ceil(s.recoverySeconds/60))})}</span><ChevronDown aria-hidden="true"/></summary><p>{uiText("日常上限")}{s.capacity}{uiText("，每")}{s.recoverySeconds/60} {uiText("分钟恢复 1 点。奖励体力长期有效。")}</p></details>
   </section>
   {s.pending.length>0&&<section className="energy-pending" aria-label={uiText("待继续处理")}>{s.pending.map(p=><div key={p.id}><span>{uiText(kindNames[p.kind])}{uiText("需补充")}{Math.max(0,p.points)} {uiText("体力")}</span><Button size="sm" disabled={busy} onClick={()=>void resume(p.id)}>{uiText("补充并继续")}</Button></div>)}</section>}
   <EnergyRewards snapshot={s} secondary={s.pending.length>0}/>
   <details className="energy-history"><summary><span>{uiText("体力明细")}</span><ChevronDown aria-hidden="true"/></summary>{s.ledger.filter(l=>l.kind!=='settle').map(l=><div key={l.id}><span>{uiText(ledgerNames[l.kind]??"体力变动")}<small>{new Date(l.createdAt).toLocaleString(uiText.locale,{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small></span><span>{l.dailyDelta+l.bonusDelta>0?'+':''}{l.dailyDelta+l.bonusDelta}</span></div>)}{!s.ledger.length&&<p>{uiText("还没有体力变动")}</p>}</details>
  </>:<Skeleton className="h-24 w-full"/>}
  {message&&<p className="energy-muted" role="status">{message}</p>}
 </DialogContent></Dialog></div>;
}
export function EnergyAccountSummary(){
 const uiText = useUiText();

 const {snapshot:s,error,reload,now}=useEnergy();
 const daily=s?currentDaily(s,now):0;
 return <div className="energy-account-summary">{error?<><p role="alert">{uiText.error(error)}</p><Button variant="outline" onClick={reload}>{uiText("重新读取")}</Button></>:s?<>
  <div className="energy-account-row"><div className="energy-account-balance"><strong>{s.unlimited?uiText("无限"):daily+s.bonus}</strong></div><EnergyRewards snapshot={s} compact/></div>
  {!s.unlimited&&daily+s.bonus===0&&<p className="energy-muted">{uiText("体力已用完，已有内容仍可学习。")}</p>}
 </>:<Skeleton className="h-20 w-full"/>}</div>;
}
