import {ClassroomRecordPage} from '@/features/courses/classroom-records';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {notFound} from 'next/navigation';
export const dynamic='force-dynamic';
export default async function Page({params}:{params:Promise<{id:string}>}){
 if(!isFeatureEnabled('course_space_v2')||!isFeatureEnabled('course_progressive_learning'))notFound();
 return <ClassroomRecordPage id={(await params).id} notebookEnabled={isFeatureEnabled('course_notebooks')} classChecksEnabled={isFeatureEnabled('course_learning_checks')} retestsEnabled={isFeatureEnabled('course_retests')}/>;
}
