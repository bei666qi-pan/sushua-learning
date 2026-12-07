type Scope = { learnerId: string; workspaceId: string; attemptId: string };
type Answer = { id: string; question_version_id: string; sequence: number; response: string[]; duration_ms: number; hints_used: number; feedback_id?:string;self_evaluation?:boolean };
type Entry = { key: string; responses: Answer[]; state: 'pending' | 'blocked'; error?: string };
type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
type Transport = (url: string, init: RequestInit) => Promise<Response>;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function validAnswers(value: unknown): value is Answer[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(answer => object(answer)
    && Object.keys(answer).every(key => ['id', 'question_version_id', 'sequence', 'response', 'duration_ms', 'hints_used', 'self_evaluation', 'feedback_id'].includes(key))
    && uuid(answer.id) && uuid(answer.question_version_id) && integer(answer.sequence) && answer.sequence > 0
    && (answer.feedback_id===undefined||uuid(answer.feedback_id))
    && (answer.self_evaluation===undefined||typeof answer.self_evaluation==='boolean')
    && integer(answer.duration_ms) && integer(answer.hints_used) && answer.hints_used <= 2147483647
    && Array.isArray(answer.response) && answer.response.every(text => typeof text === 'string'))
    && new Set(value.map(answer => answer.id)).size === value.length
    && new Set(value.map(answer => `${answer.question_version_id}:${answer.sequence}`)).size === value.length;
}

/** One owner per browser tab; cross-tab coordination belongs to the UI integration. */
export function createResponseOutbox(input: { storage: Storage; scope: Scope }) {
  const scope = { ...input.scope };
  if (![scope.learnerId, scope.workspaceId, scope.attemptId].every(uuid)) throw new Error('invalid_outbox_scope');
  const storageKey = `sushua:responses:v1:${scope.learnerId}:${scope.workspaceId}:${scope.attemptId}`;
  let entries: Entry[] = [];
  const raw = input.storage.getItem(storageKey);
  if (raw !== null) {
    let data: unknown;
    try { data = JSON.parse(raw); } catch { throw new Error('invalid_outbox'); }
    if (!object(data) || data.version !== 1 || !object(data.scope)
      || data.scope.learnerId !== scope.learnerId || data.scope.workspaceId !== scope.workspaceId || data.scope.attemptId !== scope.attemptId
      || !Array.isArray(data.entries) || data.entries.length > 1000
      || !data.entries.every(entry => object(entry) && uuid(entry.key) && validAnswers(entry.responses)
        && ['pending', 'blocked'].includes(String(entry.state)) && (entry.error === undefined || typeof entry.error === 'string'))
      || new Set(data.entries.map(entry => entry.key)).size !== data.entries.length) throw new Error('invalid_outbox');
    entries = data.entries as Entry[];
  }
  let flushing: Promise<void> | undefined;
  function persist(next: Entry[]) {
    input.storage.setItem(storageKey, JSON.stringify({ version: 1, scope, entries: next }));
    entries = next;
  }
  function mark(key: string, state: Entry['state'], error: string) {
    persist(entries.map(entry => entry.key === key ? { ...entry, state, error } : entry));
  }
  async function drain(send: Transport) {
    for (const entry of entries.filter(item => item.state === 'pending')) {
      let result: Response;
      try {
        result = await send(`/api/v1/attempts/${scope.attemptId}/responses:batch`, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': entry.key },
          body: JSON.stringify({ workspace_id: scope.workspaceId, responses: entry.responses }),
        });
      } catch {
        mark(entry.key, 'pending', 'network_error');
        break;
      }
      let body: unknown;
      try { body = await result.json(); } catch { body = null; }
      if (!result.ok) {
        const retryable = result.status === 429 || result.status >= 500
          || (object(body) && object(body.error) && body.error.retryable === true);
        const code = object(body) && object(body.error) && typeof body.error.code === 'string' ? body.error.code : 'sync_failed';
        mark(entry.key, retryable ? 'pending' : 'blocked', code);
        break;
      }
      const received = object(body) && object(body.data) && Array.isArray(body.data.responses) ? body.data.responses : [];
      const expected = new Set(entry.responses.map(answer => answer.id));
      if (received.length !== expected.size || !received.every(answer => object(answer) && typeof answer.id === 'string' && expected.delete(answer.id)) || expected.size) {
        mark(entry.key, 'pending', 'invalid_acknowledgement');
        break;
      }
      persist(entries.filter(item => item.key !== entry.key));
    }
  }
  return {
    list(): Entry[] { return structuredClone(entries); },
    enqueue(batch: { key: string; responses: Answer[] }) {
      if (!uuid(batch.key) || !validAnswers(batch.responses)) throw new Error('invalid_outbox_batch');
      const existing = entries.find(entry => entry.key === batch.key);
      if (existing) {
        if (JSON.stringify(existing.responses) !== JSON.stringify(batch.responses)) throw new Error('outbox_conflict');
        return;
      }
      if (entries.length >= 1000) throw new Error('outbox_full');
      persist([...entries, { ...structuredClone(batch), state: 'pending' }]);
    },
    retry(key: string) {
      if (flushing) throw new Error('outbox_busy');
      persist(entries.map(entry => entry.key === key ? { key: entry.key, responses: entry.responses, state: 'pending' } : entry));
    },
    flush(send: Transport): Promise<void> {
      if (!flushing) flushing = drain(send).finally(() => { flushing = undefined; });
      return flushing;
    },
  };
}
