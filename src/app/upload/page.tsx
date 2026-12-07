import {isFeatureEnabled} from '@/lib/feature-flags';
import '@/features/uploads/unified-import.css';
import React from 'react';
import {redirect} from 'next/navigation';
import {resolveUploadPurpose} from '@/features/uploads/upload-purpose';
import {UnifiedImport} from '@/features/uploads/unified-import';
import type {ImportMethod} from '@/features/uploads/import-session';
import {getStudyCapabilities} from '@/features/workspace/study-capabilities';
export const dynamic='force-dynamic';
export default async function UploadPage({searchParams}:{searchParams:Promise<{workspace?:string;action?:string;mode?:string;method?:string;title?:string;returnTo?:string;batch?:string;entry?:string}>}) {
 const q=await searchParams;
 if(q.method==='record')redirect(q.workspace?`/classroom?course=${encodeURIComponent(q.workspace)}`:'/classroom');
 const method=(['file','text','link'].includes(q.method??'')?q.method:'link') as ImportMethod;
 return <UnifiedImport starterEntry={isFeatureEnabled('starter_home')&&q.entry==='starter'} progressiveEnabled={isFeatureEnabled('course_progressive_learning')} capabilities={getStudyCapabilities()} requestedWorkspace={q.workspace} addMode={q.action==='add'} initialPurpose={resolveUploadPurpose(q.mode)} initialMethod={method} initialTitle={q.title} returnTo={q.returnTo} batchId={q.batch}/>;
}
