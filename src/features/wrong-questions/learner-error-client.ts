import {localizedFetch as fetch} from '@/i18n/browser';
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function saveLearnerError(input: {
  workspaceId: string; responseId: string; id: string; errorType: string; note?: string;
  fetcher?: typeof fetch; signal?: AbortSignal;
}): Promise<void> {
  input.signal?.throwIfAborted();
  if (![input.workspaceId,input.responseId,input.id].every(uuid) || typeof input.errorType !== 'string'
    || !input.errorType.trim() || input.errorType.length > 100
    || (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000))) throw new Error('invalid_learner_error_input');
  const response = await (input.fetcher ?? fetch)('/api/v1/error-events', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: input.signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.id },
    body: JSON.stringify({ workspace_id: input.workspaceId, response_id: input.responseId, error_type: input.errorType,
      ...(input.note !== undefined ? { note: input.note } : {}) }),
  });
  if (!response.ok) throw new Error('learner_error_save_failed');
  const body: unknown = await response.json();
  input.signal?.throwIfAborted();
  if (!record(body) || !record(body.data) || !record(body.meta) || body.meta.schema_version !== 'sushua.api.v1'
    || body.data.id !== input.id || body.data.source !== 'learner') throw new Error('invalid_learner_error_ack');
}
