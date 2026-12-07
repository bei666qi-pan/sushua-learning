import {CourseLibrary} from '@/features/courses/library';
import {isFeatureEnabled} from '@/lib/feature-flags';import {notFound,redirect} from 'next/navigation';
export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<{import?:string}>}){if(!isFeatureEnabled('course_space_v2'))notFound();if((await searchParams).import==='1')redirect('/upload?action=add&returnTo=%2Fcourses');return <CourseLibrary />;}
