'use client';
import {useUiText} from '@/i18n/text';

import {LanguageSwitch} from '@/i18n/client';
import {DataErasureSync} from '@/features/data-management/sync';
import {EnergyBar} from '@/features/energy/client';
import React,{useState,useEffect} from 'react';import {NavigationLink as Link} from '@/components/study/navigation-link';import {usePathname} from 'next/navigation';
import {BookOpen,House,Upload,Compass,UserRound,PanelLeftClose,PanelLeftOpen,Mic,ArrowLeft,MessageSquare} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {importHref} from '@/features/uploads/import-session';
import {CourseHeaderActionsContext} from './header-actions';
const nav=[{href:'/home',label:'今日',icon:House},{href:'/courses',label:'课程',icon:BookOpen},{href:'/explore',label:'题库',icon:Compass}];
export function CourseShell({children}:{children:React.ReactNode}){
 const uiText = useUiText();

 const path=usePathname()??'/',[collapsed,setCollapsed]=useState(false);
 const [focused,setFocused]=useState(false),[headerTarget,setHeaderTarget]=useState<HTMLDivElement|null>(null);
 useEffect(()=>{const media=window.matchMedia('(min-width:768px) and (max-width:1050px)');const update=()=>setCollapsed(media.matches);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 if(path==='/classroom')return <div className="v2-app v2-classroom-shell"><DataErasureSync/>{children}</div>;
 const contextual=/^\/(learn|practice|flashcards|reviews|wrong-questions|question-management)\/([^/]+)/.exec(path);
 const isHome=path==='/home'||path==='/';
 const coursePage=/^\/courses\/[^/]+/.test(path);
 const courseId=coursePage?path.split('/')[2]:contextual?.[2];
 const startHref=courseId?`/classroom?course=${encodeURIComponent(courseId)}`:'/classroom';
 const learningEntry=!isHome&&!focused&&<div className="v2-learning-entry"><Button className="v2-start-class" variant="outline" asChild><Link href={startHref}><Mic data-icon="inline-start"/>{uiText("开始上课")}</Link></Button>{path!=='/upload'&&<Button variant="ghost" size="icon" asChild><Link aria-label={uiText("导入资料")} title={uiText("导入资料")} href={importHref({workspace:courseId,returnTo:courseId?`/courses/${courseId}?tab=materials`:'/home'})}><Upload/></Link></Button>}</div>;
 const active=(href:string)=>href==='/courses'?coursePage||path==='/courses'||!!contextual:href==='/home'?path==='/home'||path==='/review':path===href;
 return <CourseHeaderActionsContext.Provider value={{target:headerTarget,setFocused}}><div className={`v2-app ${collapsed?'v2-collapsed':''}`}><a href="#study-main-content" className="skip-link">{uiText("跳到主要内容")}</a>
 <DataErasureSync/><aside className="v2-sidebar"><Link href="/home" className="v2-brand">{uiText("速刷")}</Link><Button variant="ghost" size="icon" onClick={()=>setCollapsed(!collapsed)} aria-label={collapsed?uiText("展开侧栏"):uiText("收起侧栏")}>{collapsed?<PanelLeftOpen/>:<PanelLeftClose/>}</Button>
 <nav aria-label={uiText("主导航")}>{nav.map(item=><Link key={item.href} href={item.href} aria-label={uiText(item.label)} aria-current={active(item.href)?'page':undefined}><item.icon/><span>{uiText(item.label)}</span></Link>)}</nav>
 {!focused&&<div className="v2-sidebar-bottom"><Link href="/feedback" aria-label={uiText("意见反馈")}><MessageSquare/><span>{uiText("意见反馈")}</span></Link></div>}</aside>
 <header className="v2-mobile-header v2-global-header" aria-label={uiText("账号")}><Link href="/home" className="v2-brand">{uiText("速刷")}</Link>{learningEntry}<div>{isHome&&<EnergyBar/>}<div className="course-header-assistant-slot" ref={setHeaderTarget}/><div className="v2-account-controls"><LanguageSwitch/>{!focused&&<Link className="v2-mobile-feedback" href="/feedback" aria-label={uiText("意见反馈")} title={uiText("意见反馈")} aria-current={path==='/feedback'?'page':undefined}><MessageSquare/></Link>}<Link href="/account" aria-label={uiText("我的账号")} title={uiText("我的账号")} aria-current={path==='/account'?'page':undefined}><UserRound/></Link></div></div></header>
 <div className="v2-main" id="study-main-content" tabIndex={-1}>{contextual&&!/^\/(learn|practice|flashcards|reviews|wrong-questions)\//.test(path)&&<Link className="v2-context-back" href={`/courses/${contextual[2]}`}><ArrowLeft size={16}/>{uiText("返回课程")}</Link>}{children}</div>
 <nav className="v2-mobile-nav" aria-label={uiText("手机主导航")}>{nav.map(item=><Link key={item.href} href={item.href} aria-label={uiText(item.label)} aria-current={active(item.href)?'page':undefined}><item.icon/><span>{uiText(item.label)}</span></Link>)}</nav></div></CourseHeaderActionsContext.Provider>;
}
