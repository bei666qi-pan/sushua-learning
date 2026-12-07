import React from 'react';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {DeckDetailPanel} from '@/features/flashcards/deck-detail-panel';
export const dynamic='force-dynamic';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export default async function DeckDetailPage({params,searchParams}:{params:Promise<{workspaceId:string;deckId:string}>;searchParams?:Promise<{from?:string}>}){
  if(!isFeatureEnabled('flashcards_v1'))notFound();
  const {workspaceId,deckId}=await params;
  if(!uuid.test(workspaceId)||!uuid.test(deckId))notFound();
  return <DeckDetailPanel key={`${workspaceId}:${deckId}`} workspaceId={workspaceId} deckId={deckId} reviewsEnabled={isFeatureEnabled('fsrs_v1')} fromCourse={(await searchParams)?.from==='course'}/>;
}
