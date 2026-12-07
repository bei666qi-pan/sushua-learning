import {CourseAccount} from '@/features/courses/account';
import {isFeatureEnabled} from '@/lib/feature-flags';import {notFound} from 'next/navigation';
import {headers} from 'next/headers';
import {getAuthServer} from '@/features/auth/server';
import {readAccountSummary} from '@/features/auth/account-summary';
export const dynamic='force-dynamic';
export default async function Page(){
 if(!isFeatureEnabled('course_space_v2'))notFound();
 const account=await readAccountSummary(async()=>{
  if(!isFeatureEnabled('guest_claim'))return null;
  const requestHeaders=await headers();
  return getAuthServer().api.getSession({headers:requestHeaders});
 });
 return <CourseAccount account={account}/>;
}
