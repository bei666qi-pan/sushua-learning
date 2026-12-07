import React from 'react';
import {notFound} from 'next/navigation';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {DeckPanel} from '@/features/flashcards/deck-panel';
export const dynamic='force-dynamic';
export default async function DeckPage({params}:{params:Promise<{workspaceId:string}>}){
  if(!isFeatureEnabled('flashcards_v1'))notFound();
  const {workspaceId}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(workspaceId))notFound();
  return <DeckPanel key={workspaceId} workspaceId={workspaceId} reviewsEnabled={isFeatureEnabled('fsrs_v1')}/>;
}
