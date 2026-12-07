'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import Image from 'next/image';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';

type Request=<T>(resource:string,body:unknown,key?:string,signal?:AbortSignal)=>Promise<T>;
type Connection={connected:boolean;label?:string};
const loginOrigin='https://uop.quark.cn';

export function QuarkLoginDialog({open,onOpenChange,onConnected,request}:{open:boolean;onOpenChange:(open:boolean)=>void;onConnected:(connection:Connection)=>void;request:Request}){
 const uiText = useUiText();

 const [mode,setMode]=useState<'mobile'|'qr'>('mobile'),[revision,setRevision]=useState(0),[session,setSession]=useState<{id:string;image?:string;url?:string;mode:'mobile'|'qr'}>(),[error,setError]=useState(''),[completing,setCompleting]=useState(false);
 const frame=useRef<HTMLIFrameElement>(null),connected=useRef(onConnected);connected.current=onConnected;
 useEffect(()=>{if(!open){setMode('mobile');setSession(undefined);setError('');setCompleting(false);return;}const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;let pending=false;
  setSession(undefined);setError('');setCompleting(false);
  const fail=(e:unknown)=>{if(!controller.signal.aborted){setError(e instanceof Error?e.message:'连接未完成，请重试。');setCompleting(false);}};
  async function start(){try{
   const login=await request<{id:string;image?:string;url?:string}>(mode==='mobile'?'login-mobile':'login',{},undefined,controller.signal);if(controller.signal.aborted)return;setSession({...login,mode});
   if(mode==='mobile'){
    const receive=async(event:MessageEvent)=>{
     if(event.origin!==loginOrigin||event.source!==frame.current?.contentWindow||typeof event.data!=='string'||!event.data.trim()||event.data.length>4096||/[\r\n]/.test(event.data)||pending)return;
     pending=true;setCompleting(true);setError('');
     try{const result=await request<Connection>('login-complete',{id:login.id,ticket:event.data},undefined,controller.signal);if(!controller.signal.aborted&&result.connected)connected.current(result);}catch(e){fail(e);}
    };
    window.addEventListener('message',receive);controller.signal.addEventListener('abort',()=>window.removeEventListener('message',receive),{once:true});
   }else{
    const poll=async()=>{try{const result=await request<Connection>('login-status',{id:login.id},undefined,controller.signal);if(controller.signal.aborted)return;if(result.connected){connected.current(result);return;}timer=setTimeout(()=>void poll(),2500);}catch(e){fail(e);}};
    timer=setTimeout(()=>void poll(),2500);
   }
  }catch(e){fail(e);}}
  void start();return()=>{controller.abort();clearTimeout(timer);};
 },[open,mode,revision,request]);
 const loginUrl=new URL('/cas/custom/login',loginOrigin);loginUrl.search=new URLSearchParams({custom_login_type:'mobile',client_id:'532',display:'pc',spm_b:'weblogin',...(typeof window==='undefined'?{}:{origin:window.location.origin})}).toString();
 return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="drive-login-dialog"><DialogHeader><DialogTitle>{uiText("连接夸克网盘")}</DialogTitle><DialogDescription>{mode==='mobile'?uiText("在此完成短信登录，继续导入。"):uiText("使用夸克 App 扫码，继续导入。")}</DialogDescription></DialogHeader>
  {error?<div role="alert" className="drive-login-error">{uiText.error(error)}<Button variant="outline" onClick={()=>setRevision(n=>n+1)}>{uiText("重新连接")}</Button></div>:!session||session.mode!==mode?<p role="status">{uiText("正在连接…")}</p>:mode==='mobile'?<><iframe ref={frame} key={session.id} src={loginUrl.href} title={uiText("夸克官方短信登录")} className="drive-login-frame" referrerPolicy="no-referrer"/><p className="drive-login-terms">{uiText("登录表示同意夸克的")}<a href="https://terms.alicdn.com/legal-agreement/terms/c_platform_service_agreement/20260130142844546/20260130142844546.html" target="_blank" rel="noreferrer">{uiText("服务协议")}</a>{uiText("与")}<a href="https://terms.alicdn.com/legal-agreement/terms/privacy_policy_full/20251218102539837/20251218102539837.html" target="_blank" rel="noreferrer">{uiText("隐私政策")}</a></p>{completing&&<p role="status">{uiText("正在完成连接…")}</p>}</>:<><Image unoptimized src={session.image!} alt={uiText("夸克登录二维码")} width={232} height={232}/><p role="status">{uiText("等待扫码确认…")}</p><Button variant="outline" asChild><a href={session.url} target="_blank" rel="noreferrer">{uiText("在夸克中打开")}</a></Button><Button variant="ghost" onClick={()=>setRevision(n=>n+1)}>{uiText("刷新二维码")}</Button></>}
  <Button variant="ghost" disabled={completing} onClick={()=>setMode(mode==='mobile'?'qr':'mobile')}>{mode==='mobile'?uiText("改用扫码登录"):uiText("改用短信登录")}</Button>
 </DialogContent></Dialog>;
}
