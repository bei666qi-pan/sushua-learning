import type { PostgresRuntime } from '@/db/postgres/runtime';

type ResponseRow = {
  id: string; question_version_id: string; sequence: number; response: string[]; normalized_response: string[];
  correctness: 'correct' | 'incorrect' | 'partial' | 'ungraded'; score: number; max_score: number;
  grading_method?:string; duration_ms: number; hints_used: number; answered_at: string;
};
type AttemptRow = {
  id: string; workspace_id: string; mode: 'practice' | 'exam' | 'review'; status: 'active' | 'completed' | 'abandoned';
  started_at: Date; completed_at: Date | null; saved_responses: ResponseRow[];
};
type Cursor = { version: 1; attemptId: string; sequence: number; responseId: string };

export function createAttemptReadModule(runtime: PostgresRuntime) {
  return {
    async get(actor: { learnerId: string; workspaceId: string }, input: { attemptId: string; limit?: number; cursor?: string }) {
      if (![actor.learnerId, actor.workspaceId, input.attemptId].every(uuidV7)) throw new Error('invalid_attempt_id');
      const limit = input.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_attempt_limit');
      const cursor = input.cursor === undefined ? undefined : decodeCursor(input.cursor, input.attemptId);
      return runtime.withTenant(actor, async ({ query }) => {
        // Header and page share a single snapshot even if another device submits concurrently.
        const result = await query<AttemptRow>(`SELECT a.id,a.workspace_id,a.mode,a.status,a.started_at,a.completed_at,
          COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.sequence,page.id) FROM (
            SELECT r.id,r.question_version_id,r.sequence,r.response,r.normalized_response,r.correctness,
                   r.score,r.max_score,r.duration_ms,r.hints_used,r.answered_at,coalesce((SELECT method FROM response_assessments e WHERE e.response_id=r.id),'automatic') AS grading_method
            FROM responses r WHERE r.workspace_id=a.workspace_id AND r.attempt_id=a.id
              AND ($4::integer IS NULL OR r.sequence>$4 OR (r.sequence=$4 AND r.id>$5::uuid))
            ORDER BY r.sequence,r.id LIMIT $6
          ) page),'[]'::jsonb) AS saved_responses
          FROM attempts a WHERE a.id=$1 AND a.workspace_id=$2 AND a.learner_id=$3`,
        [input.attemptId, actor.workspaceId, actor.learnerId, cursor?.sequence ?? null, cursor?.responseId ?? null, limit + 1]);
        const row = result.rows[0];
        if (!row) return null;
        const page = row.saved_responses.slice(0, limit);
        const last = page.at(-1);
        return {
          attempt: { id: row.id, workspaceId: row.workspace_id, mode: row.mode, status: row.status,
            startedAt: row.started_at.toISOString(), completedAt: row.completed_at?.toISOString() ?? null },
          responses: page.map((r) => ({ id: r.id, questionVersionId: r.question_version_id, sequence: r.sequence,
            response: r.response, normalizedResponse: r.normalized_response, correctness: r.correctness,
            score: Number(r.score), maxScore: Number(r.max_score), durationMs: r.duration_ms,
            hintsUsed: r.hints_used, gradingMethod:r.grading_method, answeredAt: new Date(r.answered_at).toISOString() })),
          ...(row.saved_responses.length > limit && last ? { nextCursor: Buffer.from(JSON.stringify({
            version: 1, attemptId: row.id, sequence: last.sequence, responseId: last.id,
          } satisfies Cursor)).toString('base64url') } : {}),
        };
      });
    },
  };
}

function decodeCursor(value: string, attemptId: string): Cursor {
  try {
    if (!value || value.length > 1024) throw new Error();
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor;
    if (!parsed || parsed.version !== 1 || parsed.attemptId !== attemptId.toLowerCase() || !uuidV7(parsed.responseId)
      || !Number.isSafeInteger(parsed.sequence) || parsed.sequence < 1 || parsed.sequence > 2147483647) throw new Error();
    return parsed;
  } catch { throw new Error('invalid_attempt_cursor'); }
}
function uuidV7(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
