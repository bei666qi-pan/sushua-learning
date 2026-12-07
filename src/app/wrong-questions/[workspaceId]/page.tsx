import React from 'react';
import { notFound } from 'next/navigation';
import { isFeatureEnabled } from '@/lib/feature-flags';
import { WrongQuestionPanel } from '@/features/wrong-questions/wrong-question-panel';

export const dynamic = 'force-dynamic';

export default async function WrongQuestionsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  if (!isFeatureEnabled('wrong_questions_v2')) notFound();
  const { workspaceId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workspaceId)) notFound();
  return <WrongQuestionPanel courseReview={isFeatureEnabled('course_space_v2')} key={workspaceId} workspaceId={workspaceId} practiceEnabled={isFeatureEnabled('server_attempts') && isFeatureEnabled('grounded_generation')} variantsEnabled={isFeatureEnabled('variants_v1')&&isFeatureEnabled('async_ingestion')&&isFeatureEnabled('grounded_generation')} />;
}
