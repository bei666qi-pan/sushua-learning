import {isFeatureEnabled} from '@/lib/feature-flags';
export function getStudyCapabilities() {
  const library=isFeatureEnabled('workspace_library');
  return {
    library, uploads:library && isFeatureEnabled('async_ingestion'),
    practice:library && isFeatureEnabled('server_attempts') && isFeatureEnabled('grounded_generation'),
    wrong:library && isFeatureEnabled('wrong_questions_v2'), cards:library && isFeatureEnabled('flashcards_v1'),
    reviews:library && isFeatureEnabled('flashcards_v1') && isFeatureEnabled('fsrs_v1'),
    generation:library && isFeatureEnabled('grounded_generation'),
  };
}
export type StudyCapabilities = ReturnType<typeof getStudyCapabilities>;
