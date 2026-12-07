import React from 'react';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {FlashcardReviewPanel} from '@/features/flashcards/card-review-panel';

export const dynamic='force-dynamic';
export default async function CardReviewPage({params,searchParams}:{params:Promise<{versionId:string}>;searchParams:Promise<{workspace?:string}>}){
 if(!isFeatureEnabled('flashcards_v1'))notFound();
 const [{versionId},{workspace}]=await Promise.all([params,searchParams]);
 if(!uuid(versionId)||!uuid(workspace))notFound();
 return <FlashcardReviewPanel versionId={versionId} workspaceId={workspace} courseReview={isFeatureEnabled('course_space_v2')}/>;
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
