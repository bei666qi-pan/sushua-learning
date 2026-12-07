import {localizedFetch as fetch} from '@/i18n/browser';
import {reviewScopeQuery,sameReviewScope,type ReviewScope} from '../courses/review-scope';
import type { WrongQuestion } from './wrong-question-read-module';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
function invalid(): never { throw new Error('invalid_wrong_question_page'); }

export function appendWrongQuestionPage(previous: WrongQuestion[], incoming: WrongQuestion[]): WrongQuestion[] {
  const ids = new Set(previous.map(item => item.questionId));
  for (const item of incoming) {
    if (ids.has(item.questionId)) throw new Error('wrong_question_history_changed');
    ids.add(item.questionId);
  }
  return [...previous, ...incoming];
}

export async function loadWrongQuestionPage(input: { learnerId?:string;scope?:ReviewScope;workspaceId: string; cursor?: string; signal?: AbortSignal; fetcher?: typeof fetch }) {
  input.signal?.throwIfAborted();
  if (!uuid(input.workspaceId) || (input.cursor !== undefined && (!text(input.cursor) || input.cursor.length > 1024))) return invalid();
  const query = new URLSearchParams({ workspace_id: input.workspaceId, limit: '20', ...(input.cursor ? { cursor: input.cursor } : {}) });
  if(input.scope)for(const [key,value] of reviewScopeQuery(input.scope))query.set(key,value);
  const response = await (input.fetcher ?? fetch)(`/api/v1/wrong-questions?${query}`, {
    credentials: 'same-origin', cache: 'no-store', signal: input.signal,headers:input.learnerId?{'x-sushua-learner-id':input.learnerId}:{},
  });
  if (!response.ok) throw new Error('wrong_question_read_failed');
  const body: unknown = await response.json();
  input.signal?.throwIfAborted();
  if(input.learnerId&&(!record(body)||!record(body.meta)||body.meta.learner_id!==input.learnerId))return invalid();
  return parseWrongQuestionPage(body, input.workspaceId,input.scope);
}

/** Validate the entire page before exposing any records to the learning UI. */
export function parseWrongQuestionPage(body: unknown, workspaceId: string,scope?:ReviewScope): { items: WrongQuestion[]; nextCursor?: string } {
  if (!uuid(workspaceId) || !record(body) || !record(body.data) || !record(body.meta)
    || body.meta.schema_version !== 'sushua.api.v1' || !uuid(body.meta.request_id)
    || !Array.isArray(body.data.items) || body.data.items.length > 100) return invalid();
  const workspaceIds=scope?body.meta.workspace_ids:[workspaceId];
  if(!Array.isArray(workspaceIds)||!workspaceIds.every(uuid)||scope&&!sameReviewScope(body.meta.review_scope as ReviewScope,scope))return invalid();
  const seen = new Set<string>();
  const items = body.data.items.map((item): WrongQuestion => {
    if (!record(item) || !uuid(item.question_id) || !uuid(item.question_version_id)
      || !uuid(item.workspace_id)||!workspaceIds.includes(item.workspace_id) || seen.has(item.question_id)
      || !text(item.stem) || !text(item.type) || (item.chapter !== undefined && !text(item.chapter))
      || typeof item.wrong_count !== 'number' || !Number.isSafeInteger(item.wrong_count) || item.wrong_count < 1
      || !date(item.last_wrong_at) || !date(item.last_answered_at)
      || !['correct', 'incorrect', 'partial', 'ungraded'].includes(String(item.last_correctness))
      || !Array.isArray(item.concepts)) return invalid();
    seen.add(item.question_id);
    const concepts = item.concepts.map(concept => {
      if (!record(concept) || !uuid(concept.id) || !text(concept.name)) return invalid();
      return { id: concept.id, name: concept.name };
    });
    let latestError: WrongQuestion['latestError'];
    if (item.latest_error !== undefined) {
      const error = item.latest_error;
      if (!record(error) || !text(error.type) || !['learner', 'rule', 'ai'].includes(String(error.source))
        || (error.source === 'ai' && error.confidence === undefined)
        || (error.confidence !== undefined && (typeof error.confidence !== 'number'
          || !Number.isFinite(error.confidence) || error.confidence < 0 || error.confidence > 1))) return invalid();
      latestError = { type: error.type, source: error.source as NonNullable<WrongQuestion['latestError']>['source'],
        ...(error.confidence !== undefined ? { confidence: error.confidence as number } : {}) };
    }
    return { questionId: item.question_id, questionVersionId: item.question_version_id, workspaceId:item.workspace_id as string,
      stem: item.stem, type: item.type, ...(item.chapter !== undefined ? { chapter: item.chapter as string } : {}),
      wrongCount: item.wrong_count, lastWrongAt: item.last_wrong_at, lastAnsweredAt: item.last_answered_at,
      lastCorrectness: item.last_correctness as WrongQuestion['lastCorrectness'], concepts,
      ...(latestError ? { latestError } : {}) };
  });
  const cursor = body.meta.next_cursor;
  if (cursor !== undefined && (!text(cursor) || cursor.length > 1024 || items.length === 0)) return invalid();
  return { items, ...(cursor !== undefined ? { nextCursor: cursor as string } : {}) };
}
