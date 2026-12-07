import type { PostgresRuntime } from '@/db/postgres/runtime';

type ErrorInput = { id: string; responseId: string; errorType: string; note?: string };

export function createLearnerErrorModule(runtime: PostgresRuntime) {
  return {
    async record(actor: { learnerId: string; workspaceId: string }, input: ErrorInput): Promise<{ id: string; status: 'created' | 'replayed' }> {
      if (![actor.learnerId, actor.workspaceId, input.id, input.responseId].every(uuidV7)
        || Object.keys(input).some((key) => !['id', 'responseId', 'errorType', 'note'].includes(key))
        || typeof input.errorType !== 'string' || !input.errorType.trim() || input.errorType.length > 100
        || (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000))) {
        throw new Error('invalid_learner_error');
      }
      return runtime.withTenant(actor, async ({ query }) => {
        const result = await query<{ result: { id: string; status: 'created' | 'replayed' } }>(
          'SELECT record_learner_error_v1($1,$2,$3,$4,$5) AS result',
          [input.id, input.responseId, actor.workspaceId, input.errorType, input.note ?? ''],
        );
        const value = result.rows[0]?.result;
        if (!value || value.id !== input.id.toLowerCase() || !['created', 'replayed'].includes(value.status)) throw new Error('invalid_learner_error_result');
        return value;
      });
    },
  };
}

function uuidV7(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
