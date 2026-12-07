import React from 'react';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {QuestionReviewPanel} from '@/features/questions/question-review-panel';

export const dynamic='force-dynamic';
export default async function QuestionReviewPage({params,searchParams}:{params:Promise<{versionId:string}>;searchParams?:Promise<{batch?:string|string[];returnTo?:string}>}) {
  if(!isFeatureEnabled('grounded_generation')) notFound();
  const {versionId}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId)) notFound();
  const query=await searchParams;
  const requested=typeof query?.batch==='string'?query.batch.split(','):[];
  const batch=requested.length<=50&&requested.includes(versionId)&&requested.every(id=>/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))?[...new Set(requested)]:[];
  const returnTo=typeof query?.returnTo==='string'&&/^\/learn\/[0-9a-f-]+(?:\?|$)/i.test(query.returnTo)?query.returnTo:undefined;
  return <QuestionReviewPanel returnTo={returnTo} batch={batch} versionId={versionId} variantsEnabled={isFeatureEnabled('variants_v1')&&isFeatureEnabled('async_ingestion')}/>;
}
