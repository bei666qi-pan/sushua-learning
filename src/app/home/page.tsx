import {CourseHome} from '@/features/courses/home';
import {isFeatureEnabled} from '@/lib/feature-flags';import {notFound} from 'next/navigation';
export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<{preview?:string}>}){
 if(!isFeatureEnabled('course_space_v2'))notFound();
 const query=await searchParams;
 return <CourseHome starterEnabled={isFeatureEnabled('starter_home')} previewStarter={process.env.NODE_ENV==='development'&&query.preview==='starter'}/>;
}
