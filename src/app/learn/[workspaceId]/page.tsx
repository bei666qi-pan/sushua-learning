import {notFound} from 'next/navigation';
import {LearningWorkspace} from '@/features/learning/learning-workspace';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const dynamic='force-dynamic';
export default async function Page({params,searchParams}:{params:Promise<{workspaceId:string}>;searchParams:Promise<{document?:string;view?:string;attempt?:string}>}){
 const [{workspaceId},query]=await Promise.all([params,searchParams]);
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
 if(!isFeatureEnabled('grounded_generation')||!isFeatureEnabled('server_attempts')||![workspaceId,query.document,query.attempt].filter(Boolean).every(v=>uuid.test(v!)))notFound();
 return <LearningWorkspace workspaceId={workspaceId} documentVersionId={query.document} initialView={query.view==='source'?'source':'practice'} attemptId={query.attempt}/>;
}
