'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import Link from 'next/link';
import {LegacyBankClaimPanel} from '@/components/legacy-bank-claim-panel';
import {forgetBank,rememberBank} from '@/features/quiz/bank-bookmarks';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import {copyShareLink} from '@/components/study/share-link';
import {useRouter} from 'next/navigation';
import type {Visibility} from '@/lib/types';
export function BankManagement({slug,claimEnabled,pendingClaim=false}:{slug:string;claimEnabled:boolean;pendingClaim?:boolean}){
 const uiText = useUiText();

 const library=useStudyLibrary(false),identity=library.enabled?library.learnerId:'local-browser';
 const router=useRouter();const [bank,setBank]=useState<{title:string;visibility:Visibility}|null>(null),[owner,setOwner]=useState(false),[title,setTitle]=useState(''),[count,setCount]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[manualShare,setManualShare]=useState(false);
 async function call(method='GET',body?:unknown){const key=localStorage.getItem(`sushua:owner:${slug}`);const res=await fetch(`/api/banks/${encodeURIComponent(slug)}`,{method,headers:{'content-type':'application/json',...(key?{'x-owner-key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});const data=await res.json();if(!res.ok)throw Error(data.error??'操作未完成，请重试。');return data;}
 useEffect(()=>{let active=true;void call().then(data=>{if(active){setBank(data.bank);setTitle(data.bank.title);setOwner(data.isOwner);setCount(data.questions.length);}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};
 // Same access rule as the bank read API; only the route scope triggers loading.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[slug]);
 async function change(fields:{title?:string;visibility?:Visibility}){if(busy||!bank)return;setBusy(true);setError('');setMessage('');try{await call('PATCH',fields);const next={...bank,...fields};setBank(next);rememberBank({slug,title:next.title,count},identity);setMessage('已保存');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function remove(){if(busy||!window.confirm(`确定删除「${bank?.title}」？题目数据将被删除，无法恢复。`))return;setBusy(true);try{await call('DELETE');forgetBank(slug,identity);router.push('/workspaces');}catch(e){setError((e as Error).message);setBusy(false);}}
 const url=typeof window==='undefined'?'':`${window.location.origin}/b/${encodeURIComponent(slug)}`;
 return <main className="study-shell"><Link href="/workspaces" className="study-text-link">{uiText("返回我的资料")}</Link><h1 className="mt-6 text-2xl font-semibold">{uiText("分享与管理")}</h1>{error&&<p role="alert" className="mt-4 text-bad">{uiText.error(error)}</p>}{message&&<p role="status" className="mt-4 text-pine">{message}</p>}{!bank&&!error?<p className="mt-4" role="status">{uiText("正在读取题库…")}</p>:null}{bank&&<div className="mt-6 space-y-5"><h2 className="text-lg">{bank.title}</h2><Link href={`/b/${encodeURIComponent(slug)}`} className="study-button">{uiText("进入学习")}</Link>{bank.visibility!=='private'&&<div><button className="study-outline-button" onClick={async()=>{const copied=await copyShareLink(url,navigator.clipboard);setManualShare(!copied);setMessage(copied?'分享链接已复制':'请复制下方链接');}}>{uiText("复制分享链接")}</button>{manualShare&&<input aria-label={uiText("分享链接")} className="mt-3 w-full rounded border border-line p-3" readOnly value={url}/>}</div>}{owner&&<><label className="block">{uiText("题库名称")}<input className="mt-2 block w-full rounded-lg border border-line px-3 py-2" value={title} onChange={e=>setTitle(e.target.value)} maxLength={80}/></label><button className="study-outline-button" disabled={busy||!title.trim()} onClick={()=>void change({title:title.trim()})}>{uiText("保存名称")}</button><fieldset disabled={busy}><legend>{uiText("可见性")}</legend><div className="mt-2 flex flex-wrap gap-3">{([['private','仅自己可见'],['unlisted','持链接可见'],['public','公开']] as const).map(([value,label])=><button key={value} aria-pressed={bank.visibility===value} className="study-outline-button" onClick={()=>void change({visibility:value})}>{uiText(label)}</button>)}</div></fieldset>{claimEnabled&&<LegacyBankClaimPanel slug={slug} pendingAfterLogin={pendingClaim}/>}<button className="min-h-11 text-bad underline" disabled={busy} onClick={()=>void remove()}>{uiText("删除整个题库")}</button></>}</div>}</main>;
}
