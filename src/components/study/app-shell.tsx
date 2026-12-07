'use client';
import {useUiText} from '@/i18n/text';

import {LanguageSwitch} from '@/i18n/client';
import React,{useEffect,useRef} from 'react';
import {ClassroomRecordingProvider} from '@/features/courses/classroom-recording-session';
import {ClassroomRecordingDock} from '@/features/courses/classroom-recording-dock';
import {CourseShell} from '@/features/courses/shell';
import {EnergyBar} from '@/features/energy/client';
import Link from 'next/link';
import Image from 'next/image';
import {NavigationLink} from './navigation-link';
import {usePathname} from 'next/navigation';
import {StudyLibraryProvider,useStudyLibrary} from '@/features/workspace/use-study-library';
import type {StudyCapabilities} from '@/features/workspace/study-capabilities';
import {Icon,type IconName} from './icon';
const navigation:{href:string;label:string;icon:IconName}[]=[{href:'/',label:'学习首页',icon:'home'},{href:'/workspaces',label:'学习记录',icon:'book'},{href:'/explore',label:'题库广场',icon:'search'}];
const desktopNavigation=[...navigation,{href:'/feedback',label:'意见反馈'}];
type ShellProps={children:React.ReactNode;capabilities:StudyCapabilities;authEnabled:boolean;courseEnabled?:boolean;recordingEnabled?:boolean};
export function AppShell({children,capabilities,authEnabled,courseEnabled=false,recordingEnabled=false}:ShellProps){return <StudyLibraryProvider enabled={capabilities.library}><Shell capabilities={capabilities} authEnabled={authEnabled} courseEnabled={courseEnabled} recordingEnabled={recordingEnabled}>{children}</Shell></StudyLibraryProvider>;}
function Shell({children,capabilities,authEnabled,courseEnabled=false,recordingEnabled=false}:ShellProps){
 const uiText = useUiText();

 const pathname=usePathname()??'/';const focus=/^\/(b|practice|reviews)\//.test(pathname);
 const {identityKind}=useStudyLibrary(capabilities.library);const previous=useRef(pathname);
 useEffect(()=>{
  const old=previous.current;
  if(['/','/workspaces','/explore'].includes(old)&&old!==pathname){try{sessionStorage.setItem('sushua:return-path',old);}catch{}}
  previous.current=pathname;
 },[pathname]);
 const upload='/upload';
 if(courseEnabled){const content=<CourseShell>{children}</CourseShell>;return recordingEnabled?<ClassroomRecordingProvider>{content}<ClassroomRecordingDock/></ClassroomRecordingProvider>:content;}
 return <div className={`app-shell ${focus?'app-focus':''}`}>
  <a className="skip-link" href="#study-main-content">{uiText("跳到主要内容")}</a>
  {!focus&&<header className="app-header"><div className="app-header-inner"><NavigationLink href="/" className="app-brand"><Image src="/logo.png" alt="" width={28} height={28} priority/><span>{uiText("速刷")}</span></NavigationLink><nav aria-label={uiText("主导航")} className="desktop-nav">{desktopNavigation.map(item=><NavigationLink key={item.href} href={item.href} aria-current={(item.href==='/'?pathname==='/':pathname.startsWith(item.href))?'page':undefined}>{uiText(item.label)}</NavigationLink>)}</nav><div className="app-account"><LanguageSwitch/>{pathname==='/'&&<EnergyBar/>}{authEnabled?<NavigationLink className="account-link" href="/login">{identityKind==='user'?uiText("我的账号"):uiText("登录")}</NavigationLink>:<span className="account-label">{uiText("游客")}</span>}{pathname!=='/upload'&&!pathname.startsWith('/learn/')&&<NavigationLink href={upload} className="study-button"><Icon name="upload"/><span>{uiText("上传资料")}</span></NavigationLink>}</div></div></header>}
  <div id="study-main-content" className="app-content" tabIndex={-1}>{children}</div>
  {!focus&&<><footer className="app-footer"><span>{uiText("所有资料，上传即刷")}</span><NavigationLink className="app-mobile-feedback" href="/feedback">{uiText("意见反馈")}</NavigationLink></footer><nav className="mobile-nav" aria-label={uiText("手机主导航")}>{navigation.map(item=><NavigationLink key={item.href} href={item.href} aria-current={(item.href==='/'?pathname==='/':pathname.startsWith(item.href))?'page':undefined}><Icon name={item.icon}/><span>{uiText(item.label)}</span></NavigationLink>)}</nav></>}
 </div>;
}
export function StudyBackLink({fallback='/workspaces',children='返回学习记录'}:{fallback?:string;children?:React.ReactNode}){
 const [href,setHref]=React.useState(fallback);
 useEffect(()=>{try{const previous=sessionStorage.getItem('sushua:return-path');if(previous&&['/','/workspaces','/explore'].includes(previous))setHref(previous);}catch{}},[]);
 return <Link href={href} className="study-back"><Icon name="back"/>{children}</Link>;
}
