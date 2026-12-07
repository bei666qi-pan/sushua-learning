const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function claimReturnPath(workspaceId: string): string {
  return `/workspaces?claim=${encodeURIComponent(workspaceId)}`;
}

export function parsePendingClaim(value: string | undefined): string | undefined {
  return value && UUID_V7.test(value) ? value : undefined;
}

export type StudyIntent = 'reviews' | 'wrong' | 'practice' | 'cards';
export function parseStudyIntent(value: string | undefined): StudyIntent | undefined {
  return value === 'reviews' || value === 'wrong' || value === 'practice' || value === 'cards' ? value : undefined;
}
export function studyDestination(intent: StudyIntent, workspaceId: string): string {
  const routes = {reviews: 'reviews', wrong: 'wrong-questions', practice: 'learn', cards: 'flashcards'};
  return `/${routes[intent]}/${encodeURIComponent(workspaceId)}`;
}
export function studyEntryHref(intent: StudyIntent, items: readonly {id: string}[]): string {
  return items.length === 1 ? studyDestination(intent, items[0].id) : `/workspaces?intent=${intent}`;
}
