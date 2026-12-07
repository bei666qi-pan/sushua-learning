import React from 'react';
import { LearnerErrorForm } from '../wrong-questions/learner-error-form';

export function PracticeErrorReflection({ workspaceId, learnerId, enabled = false, pending = false, response }: {
  workspaceId: string; learnerId?: string; enabled?: boolean; pending?: boolean;
  response?: { id: string; grading?: { correctness: string } };
}) {
  if (!enabled || pending || !response?.grading || !['incorrect','partial'].includes(response.grading.correctness)) return null;
  return <LearnerErrorForm key={`${learnerId}:${response.id}`} learnerId={learnerId} workspaceId={workspaceId} responseId={response.id} />;
}
