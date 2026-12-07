import { notFound } from 'next/navigation';
import { isFeatureEnabled } from '@/lib/feature-flags';
import { PracticePanel } from '@/features/quiz/practice-panel';
export const dynamic = 'force-dynamic';
export default async function PracticePage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ attempt?: string; version?: string; from?: string; document?:string }> }) {
  if (!isFeatureEnabled('server_attempts') || !isFeatureEnabled('grounded_generation')) notFound();
  const [{ workspaceId }, { attempt, version, from, document }] = await Promise.all([params, searchParams]);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(workspaceId) || (attempt !== undefined && !uuid.test(attempt)) || (version !== undefined && !uuid.test(version)) || (document !== undefined && !uuid.test(document))) notFound();
  return <PracticePanel key={`${workspaceId}:${attempt ?? ''}:${version ?? ''}`} workspaceId={workspaceId} attemptId={attempt} documentVersionId={document} questionVersionId={version} entryContext={from === 'review' ? 'review' : undefined} errorReflectionEnabled={isFeatureEnabled('wrong_questions_v2')} tutoringEnabled={isFeatureEnabled('grounded_explanations')} uploadsEnabled={isFeatureEnabled('async_ingestion')} />;
}
