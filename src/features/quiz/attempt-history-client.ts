export type SavedResponse = { id: string; question_version_id: string; sequence: number; response: string[]; hints_used?:number; grading?: { correctness: string; score: number; maxScore: number } };
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function loadAttemptHistory(input: {
  workspaceId: string; attemptId: string; signal?: AbortSignal;
  read(url: string, init?: RequestInit): Promise<unknown>;
}) {
  if (!uuid(input.workspaceId) || !uuid(input.attemptId)) throw new Error('invalid_attempt_history');
  let cursor: string | undefined;
  let learnerId: string | undefined;
  let status: 'active' | 'completed' | undefined;
  const cursors = new Set<string>();
  const ids = new Set<string>();
  const responses: SavedResponse[] = [];
  do {
    input.signal?.throwIfAborted();
    const query = new URLSearchParams({ workspace_id: input.workspaceId, limit: '100', ...(cursor ? { cursor } : {}) });
    const body = await input.read(`/api/v1/attempts/${input.attemptId}?${query}`, { signal: input.signal });
    input.signal?.throwIfAborted();
    if (!object(body) || !object(body.data) || !object(body.data.attempt) || !object(body.meta)
      || body.data.attempt.id !== input.attemptId || body.data.attempt.workspace_id !== input.workspaceId
      || !uuid(body.meta.learner_id) || !['active', 'completed'].includes(String(body.data.attempt.status))
      || !Array.isArray(body.data.responses) || body.data.responses.length > 100) throw new Error('invalid_attempt_history');
    const nextStatus = body.data.attempt.status as 'active' | 'completed';
    if ((learnerId && learnerId !== body.meta.learner_id) || (status && status !== nextStatus)) throw new Error('attempt_history_changed');
    learnerId = body.meta.learner_id; status = nextStatus;
    for (const answer of body.data.responses) {
      if (!object(answer) || !uuid(answer.id) || !uuid(answer.question_version_id)
        || typeof answer.sequence !== 'number' || !Number.isSafeInteger(answer.sequence) || answer.sequence < 1
        || !Array.isArray(answer.response) || !answer.response.every(item => typeof item === 'string') || ids.has(answer.id)) throw new Error('invalid_attempt_history');
      ids.add(answer.id);
      let grading: SavedResponse['grading'];
      if ('correctness' in answer || 'score' in answer || 'max_score' in answer) {
        if (!['correct', 'incorrect', 'partial', 'ungraded'].includes(String(answer.correctness))
          || typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0
          || typeof answer.max_score !== 'number' || !Number.isFinite(answer.max_score) || answer.max_score <= 0 || answer.score > answer.max_score) throw new Error('invalid_attempt_history');
        grading = { correctness: String(answer.correctness), score: answer.score, maxScore: answer.max_score };
      }
      responses.push({ id: answer.id, question_version_id: answer.question_version_id, sequence: answer.sequence, response: answer.response, hints_used: typeof answer.hints_used==='number'?answer.hints_used:0, ...(grading ? { grading } : {}) });
    }
    const next = body.meta.next_cursor;
    if (next !== undefined && (typeof next !== 'string' || !next || next.length > 1024 || cursors.has(next) || body.data.responses.length === 0)) throw new Error('invalid_attempt_history');
    cursor = next as string | undefined;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { learnerId: learnerId!, status: status!, responses };
}

/** Only a server-confirmed new attempt has no earlier answers to restore. */
export function historyFromCreatedAttempt(body:unknown,scope:{workspaceId:string;attemptId:string;clientKey:string}) {
 if(!object(body)||!object(body.data)||!object(body.meta)||body.meta.idempotent_replay!==false)return undefined;
 const attempt=body.data;
 if(!uuid(scope.workspaceId)||!uuid(scope.attemptId)||!scope.clientKey
  ||attempt.id!==scope.attemptId||attempt.workspace_id!==scope.workspaceId||attempt.client_key!==scope.clientKey
  ||!uuid(attempt.learner_id)||attempt.mode!=='practice'||attempt.status!=='active')return undefined;
 return {learnerId:attempt.learner_id,status:'active' as const,responses:[] as SavedResponse[]};
}
