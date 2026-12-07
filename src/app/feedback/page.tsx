
import {getUiText} from '@/i18n/server';
import Link from 'next/link';
import {StudyMascot} from '@/components/study/study-mascot';
import {FeedbackForm} from '@/features/engagement/feedback-form';
import {isFeatureEnabled} from '@/lib/feature-flags';
import './feedback.css';

export const dynamic = 'force-dynamic';
export async function generateMetadata(){const uiText=await getUiText();return {title:uiText('意见反馈 · 速刷')};}

export default async function FeedbackPage({searchParams}:{searchParams:Promise<{category?:string}>}) {
 const uiText = await getUiText();

 const dataCategory=(await searchParams).category==='data';
 return <main className="feedback-page">
  <header className="feedback-heading">
   <div className="feedback-title-row">
   <h1>{uiText("帮速刷变得更好用")}</h1>
   <StudyMascot smiling/>
   </div>
  <div className="v2-actions"><Link href="/account/data">{uiText("导出学习数据")}</Link><Link href="/account/operations">{uiText("处理记录")}</Link><Link href="/account">{uiText("返回账号")}</Link></div>
  </header>
  {isFeatureEnabled('workspace_library') ? <FeedbackForm initialCategory={dataCategory?'数据问题':'使用问题'}/> : <div role="status" className="feedback-panel feedback-unavailable"><h2>{uiText("意见入口暂未开放")}</h2><p>{uiText("请稍后再来，感谢你的关注。")}</p><Link href="/" className="feedback-primary">{uiText("返回首页")}</Link></div>}
 </main>;
}
