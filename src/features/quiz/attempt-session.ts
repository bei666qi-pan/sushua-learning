import {localizedFetch as fetch} from '@/i18n/browser';
import { createResponseOutbox } from './response-outbox';

type OutboxInput = Parameters<typeof createResponseOutbox>[0];
type Batch = Parameters<ReturnType<typeof createResponseOutbox>['enqueue']>[0];
type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Browser request coordinator; the page owns rendering and identity lifecycle. */
export function createAttemptSession(input: OutboxInput & {
  currentLearnerId(): string | null;
  transport?: Transport;
  initialStatus?: 'active' | 'completed';
}) {
  const scope = { ...input.scope };
  const outbox = createResponseOutbox({ storage: input.storage, scope });
  const transport: Transport = input.transport ?? ((url, init) => fetch(url, init));
  let status: 'active' | 'completing' | 'completed' = input.initialStatus ?? 'active';
  let completing: Promise<void> | undefined;
  let disposed = false;
  const abort = new AbortController();
  function checkIdentity() {
    if (disposed) throw new Error('attempt_session_closed');
    if (input.currentLearnerId() !== scope.learnerId) throw new Error('learner_changed');
  }
  const send: Transport = (url, init) => {
    checkIdentity();
    return transport(url, { ...init, signal: abort.signal });
  };
  async function finish() {
    try {
      await outbox.flush(send);
      checkIdentity();
      if (outbox.list().length) throw new Error('answers_not_synced');
      const result = await send(`/api/v1/attempts/${scope.attemptId}/complete`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `complete:${scope.attemptId}` },
        body: JSON.stringify({ workspace_id: scope.workspaceId }),
      });
      checkIdentity();
      const body: unknown = await result.json().catch(() => null);
      if (!result.ok) {
        const code = object(body) && object(body.error) && typeof body.error.code === 'string' ? body.error.code : 'completion_failed';
        throw new Error(code);
      }
      if (!object(body) || !object(body.data) || body.data.id !== scope.attemptId || body.data.status !== 'completed') {
        throw new Error('invalid_completion_acknowledgement');
      }
      status = 'completed';
    } finally {
      if (status !== 'completed') status = 'active';
    }
  }
  return {
    snapshot() {
      const entries = outbox.list();
      return { status, pending: entries.filter(entry => entry.state === 'pending').length,
        blocked: entries.filter(entry => entry.state === 'blocked').length, entries };
    },
    record(batch: Batch) {
      checkIdentity();
      if (status !== 'active') throw new Error('attempt_not_active');
      outbox.enqueue(batch);
    },
    async sync() {
      checkIdentity();
      if (status !== 'active') throw new Error('attempt_not_active');
      await outbox.flush(send);
      checkIdentity();
    },
    retry(key: string) {
      checkIdentity();
      if (status !== 'active') throw new Error('attempt_not_active');
      outbox.retry(key);
    },
    async complete(): Promise<void> {
      checkIdentity();
      if (status === 'completed') return;
      if (!completing) {
        status = 'completing';
        completing = finish().finally(() => { completing = undefined; });
      }
      return completing;
    },
    dispose() { disposed = true; abort.abort(); },
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
