import React from 'react';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {parseReviewScope} from '@/features/courses/review-scope';
import {ReviewPanel} from '@/features/flashcards/review-panel';

export const dynamic='force-dynamic';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export default async function ReviewsPage({params,searchParams}:{params:Promise<{workspaceId:string}>;searchParams?:Promise<{queue?:string|string[];deck_id?:string|string[];course_id?:string|string[];content_id?:string|string[];section_id?:string|string[]}>}){
  if(!isFeatureEnabled('flashcards_v1')||!isFeatureEnabled('fsrs_v1'))notFound();
  const {workspaceId}=await params;
  if(!uuid.test(workspaceId))notFound();
  const query=await searchParams;
  let scope;try{scope=parseReviewScope(new URLSearchParams(Object.entries(query??{}).flatMap(([key,value])=>value===undefined?[]:Array.isArray(value)?value.map(item=>[key,item] as [string,string]):[[key,value]])));}catch{notFound();}
  if(scope&&scope.courseId!==workspaceId)notFound();
  const initialQueue=query?.queue==='new'?'new':'due';
  const rawDeck=query?.deck_id,deckId=typeof rawDeck==='string'&&uuid.test(rawDeck)?rawDeck:undefined;
  return <ReviewPanel scope={scope} courseReview={isFeatureEnabled('course_space_v2')} initialQueue={initialQueue} key={`${workspaceId}:${initialQueue}:${deckId??'all'}`} workspaceId={workspaceId} {...(deckId?{deckId}:{})}/>;
}
