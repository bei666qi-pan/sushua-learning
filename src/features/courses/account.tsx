'use client';
import {useUiText} from '@/i18n/text';

import {LanguageSettings} from '@/i18n/client';
import {EnergyAccountSummary,EnergyBar} from '@/features/energy/client';
import React,{useState} from 'react';import Link from 'next/link';import {useRouter} from 'next/navigation';
import {BookOpen,ChevronRight,Download,History,MessageSquare,ShieldCheck,UserRound} from 'lucide-react';
import {Button} from '@/components/ui/button';import {SectionHeading} from './common';import {DeleteDataDialog} from '@/features/data-management/delete-dialog';
import type {AccountSummary} from '@/features/auth/account-summary';
const entries=[{href:'/courses',title:'管理课程',icon:BookOpen},{href:'/account/data',title:'导出学习数据',icon:Download},{href:'/account/operations',title:'处理记录',icon:History},{href:'/feedback',title:'意见反馈',icon:MessageSquare},{href:'/privacy',title:'隐私说明',icon:ShieldCheck}];
export function CourseAccount({account={kind:'guest'}}:{account?:AccountSummary}){
 const uiText = useUiText();
const [deleting,setDeleting]=useState(false);const router=useRouter();return <main className="v2-page v2-account"><SectionHeading title={uiText("我的账号")}/>
 <section className="v2-account-profile" aria-labelledby="account-profile-title">
  <span className="v2-account-avatar" aria-hidden="true"><UserRound/></span>
  <div className="v2-account-details"><h2 id="account-profile-title">{uiText("学习账号")}</h2>
   <p className="v2-account-identity">{account.kind==='user'?account.displayName:account.kind==='guest'?uiText("尚未登录"):uiText("账号暂不可用")}</p>
   {account.kind==='guest'&&<p className="v2-account-caption">{uiText("登录后可认领当前学习数据，在不同设备继续学习。")}</p>}
   {account.kind==='error'&&<p className="v2-account-caption" role="alert">{uiText("账号信息暂时无法读取，请重试。")}</p>}
  </div>
  {account.kind==='error'?<Button className="v2-account-action" variant="ghost" onClick={()=>router.refresh()}>{uiText("重新读取")}</Button>:<Button className="v2-account-action" variant={account.kind==='user'?'ghost':'default'} asChild><Link href="/login?next=%2Faccount">{account.kind==='user'?<>{uiText("管理账号")}<ChevronRight aria-hidden="true"/></>:uiText("登录")}</Link></Button>}
 </section>
 <LanguageSettings/>
 <section id="account-energy" className="v2-account-quota energy-account-card" aria-labelledby="account-quota-title"><div className="energy-account-heading"><h2 id="account-quota-title">{uiText("学习体力")}</h2><EnergyBar autoOpen={false} label={uiText("详情")}/></div><EnergyAccountSummary/></section>
 <section className="v2-account-group" aria-labelledby="account-data-title"><h2 id="account-data-title" className="sr-only">{uiText("账号与数据")}</h2><div className="v2-data-entries">{entries.map(e=><Link href={e.href} key={e.href} className="v2-data-entry"><e.icon aria-hidden="true"/><div><h3>{uiText(e.title)}</h3></div><ChevronRight className="v2-data-chevron" aria-hidden="true"/></Link>)}</div></section>
 <details className="v2-data-danger"><summary><h2 id="account-cleanup-title">{uiText("清空学习数据")}</h2><ChevronRight aria-hidden="true"/></summary><div className="v2-account-cleanup-content"><p>{uiText("保留账号与体力。清空后无法恢复，建议先导出备份。")}</p><div className="v2-account-danger-actions"><Button variant="ghost" className="v2-clear-data-action" onClick={()=>setDeleting(true)}>{uiText("继续清空")}</Button><Button variant="ghost" asChild><Link href="/account/operations">{uiText("处理记录")}</Link></Button></div></div></details>
 {deleting&&<DeleteDataDialog open onOpenChange={setDeleting} onSubmitted={()=>router.push('/account/operations')}/>}
 </main>;}
