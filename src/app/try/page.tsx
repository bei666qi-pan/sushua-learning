import {getUiText} from '@/i18n/server';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {StarterExperience} from '@/features/first-learning/experience';
export const dynamic='force-dynamic';
export async function generateMetadata(){const uiText=await getUiText();return {title:uiText('体验示例 · 速刷')};}
export default function Page(){
 if(!isFeatureEnabled('starter_home')||!isFeatureEnabled('course_space_v2'))notFound();
 return <StarterExperience/>;
}
