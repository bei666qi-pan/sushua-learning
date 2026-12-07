import {createHash} from 'node:crypto';
import {resolveReviewScope,reviewRangesJson,reviewSourceFilter} from '../courses/learning-content-store';
import type {ReviewScope} from '../courses/review-scope';
import type { PostgresRuntime } from "@/db/postgres/runtime";

type Actor = { learnerId: string };
type Cursor = { scopeKey?:string;version: 2; lastWrongAt: string; questionId: string };

export type WrongQuestion = {
  questionId: string;
  questionVersionId: string;
  workspaceId: string;
  stem: string;
  type: string;
  chapter?: string;
  wrongCount: number;
  lastWrongAt: string;
  lastAnsweredAt: string;
  lastCorrectness: "correct" | "incorrect" | "partial" | "ungraded";
  concepts: Array<{ id: string; name: string }>;
  latestError?: { type: string; source: "learner" | "rule" | "ai"; confidence?: number };
};

export function createWrongQuestionReadModule(runtime: PostgresRuntime) {
  return {
    async list(actor: Actor, input: { scope?:ReviewScope;workspaceId: string; conceptId?: string; cursor?: string; limit?: number }): Promise<{ items: WrongQuestion[]; nextCursor?: string;scope?:ReviewScope;workspaceIds?:string[] }> {
      assertUuidV7(actor.learnerId, "invalid_wrong_question_learner");
      assertUuidV7(input.workspaceId, "invalid_workspace_id");
      if (input.conceptId) assertUuidV7(input.conceptId, "invalid_concept_id");
      const limit = normalizeLimit(input.limit);

      return runtime.withTenant(actor, async tx => {
        const {query}=tx;
        if(input.scope&&input.scope.courseId!==input.workspaceId)throw Error('invalid_workspace_id');
        const resolved=input.scope?await resolveReviewScope(tx,actor.learnerId,input.scope):undefined;
        const ranges=resolved?reviewRangesJson(resolved.ranges):undefined;
        const scopeKey=resolved?createHash('sha256').update(JSON.stringify(input.scope)+ranges).digest('hex'):undefined;
        const cursor=input.cursor?decodeCursor(input.cursor):undefined;
        if(cursor&&cursor.scopeKey!==scopeKey)throw Error('invalid_wrong_question_cursor');
        const result = await query<WrongQuestionRow>(
          `WITH wrong_responses AS (
             SELECT r.id,r.question_version_id,r.answered_at,qv.question_id
               FROM responses r
               JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
               JOIN question_versions qv ON qv.id=r.question_version_id AND qv.workspace_id=r.workspace_id
              WHERE r.workspace_id=ANY($1::uuid[]) AND a.learner_id=$2 AND r.correctness IN ('incorrect','partial')
                ${resolved?`AND ${reviewSourceFilter('r.workspace_id','qv.id','question_sources','$7')}`:''}
           ), wrong AS (
             SELECT question_id,count(*)::int AS wrong_count,max(answered_at) AS last_wrong_at
               FROM wrong_responses GROUP BY question_id
           )
           SELECT q.id AS question_id,v.id AS question_version_id,v.workspace_id,v.stem,q.type,v.chapter,
                  wrong.wrong_count,wrong.last_wrong_at,wrong.last_wrong_at::text AS cursor_last_wrong_at,
                  latest.answered_at AS last_answered_at,latest.correctness AS last_correctness,
                  COALESCE((
                    SELECT json_agg(json_build_object('id',c.id,'name',c.name) ORDER BY c.name,c.id)
                    FROM (
                      SELECT DISTINCT c.id,c.name FROM wrong_responses wr
                      JOIN question_concepts qc ON qc.question_version_id=wr.question_version_id AND qc.workspace_id=ANY($1::uuid[])
                      JOIN concepts c ON c.id=qc.concept_id AND c.workspace_id=qc.workspace_id
                      WHERE wr.question_id=q.id
                    ) c
                  ),'[]'::json) AS concepts,
                  latest_error.error_type AS latest_error_type,latest_error.source AS latest_error_source,
                  latest_error.confidence AS latest_error_confidence
             FROM wrong
             JOIN questions q ON q.id=wrong.question_id AND q.workspace_id=ANY($1::uuid[])
             JOIN LATERAL (
               SELECT qv.* FROM wrong_responses wr
               JOIN question_versions qv ON qv.id=wr.question_version_id AND qv.workspace_id=ANY($1::uuid[])
               WHERE wr.question_id=q.id ORDER BY wr.answered_at DESC,wr.id DESC LIMIT 1
             ) v ON true
             JOIN LATERAL (
               SELECT r.answered_at,r.correctness FROM responses r
               JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
               JOIN question_versions qv ON qv.id=r.question_version_id AND qv.workspace_id=r.workspace_id
               WHERE r.workspace_id=ANY($1::uuid[]) AND qv.question_id=q.id AND a.learner_id=$2
               ORDER BY r.answered_at DESC,r.id DESC LIMIT 1
             ) latest ON true
             LEFT JOIN LATERAL (
               SELECT e.error_type,e.source,e.confidence FROM error_events e
               JOIN responses r ON r.id=e.response_id AND r.workspace_id=e.workspace_id
               JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
               JOIN question_versions qv ON qv.id=r.question_version_id AND qv.workspace_id=r.workspace_id
               WHERE r.workspace_id=ANY($1::uuid[]) AND qv.question_id=q.id AND a.learner_id=$2
               ORDER BY e.created_at DESC,e.id DESC LIMIT 1
             ) latest_error ON true
            WHERE ($3::uuid IS NULL OR EXISTS (
              SELECT 1 FROM wrong_responses wr
              JOIN question_concepts qc ON qc.question_version_id=wr.question_version_id AND qc.workspace_id=ANY($1::uuid[])
              WHERE wr.question_id=q.id AND qc.concept_id=$3
            ))
              AND ($4::timestamptz IS NULL OR wrong.last_wrong_at < $4 OR (wrong.last_wrong_at=$4 AND q.id < $5::uuid))
            ORDER BY wrong.last_wrong_at DESC,q.id DESC
            LIMIT $6`,
          [resolved?resolved.ranges.map(item=>item.workspaceId):[input.workspaceId], actor.learnerId, input.conceptId ?? null, cursor?.lastWrongAt ?? null, cursor?.questionId ?? null, limit + 1,...(resolved?[ranges]:[])],
        );
        const rows = result.rows.slice(0, limit);
        const last = rows.at(-1);
        return {
          items: rows.map(toWrongQuestion),...(resolved?{scope:input.scope,workspaceIds:resolved.ranges.map(item=>item.workspaceId)}:{}),
          ...(result.rows.length > limit && last ? { nextCursor: encodeCursor({ ...(scopeKey?{scopeKey}:{}),version: 2, lastWrongAt: last.cursor_last_wrong_at, questionId: last.question_id }) } : {}),
        };
      });
    },
  };
}

type WrongQuestionRow = {
  question_id: string;
  question_version_id: string;
  workspace_id: string;
  stem: string;
  type: string;
  chapter: string | null;
  wrong_count: number;
  last_wrong_at: Date | string;
  cursor_last_wrong_at: string;
  last_answered_at: Date | string;
  last_correctness: WrongQuestion["lastCorrectness"];
  concepts: unknown;
  latest_error_type: string | null;
  latest_error_source: "learner" | "rule" | "ai" | null;
  latest_error_confidence: number | null;
};

function toWrongQuestion(row: WrongQuestionRow): WrongQuestion {
  const confidence = row.latest_error_confidence;
  if ((row.latest_error_source === 'ai' && confidence == null)
    || (confidence != null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1))) {
    throw new Error('invalid_wrong_question_row');
  }
  return {
    questionId: row.question_id,
    questionVersionId: row.question_version_id,
    workspaceId: row.workspace_id,
    stem: row.stem,
    type: row.type,
    ...(row.chapter ? { chapter: row.chapter } : {}),
    wrongCount: Number(row.wrong_count),
    lastWrongAt: asIso(row.last_wrong_at),
    lastAnsweredAt: asIso(row.last_answered_at),
    lastCorrectness: row.last_correctness,
    concepts: parseConcepts(row.concepts),
    ...(row.latest_error_type && row.latest_error_source ? { latestError: {
      type: row.latest_error_type, source: row.latest_error_source,
      ...(confidence != null ? { confidence } : {}),
    } } : {}),
  };
}

function parseConcepts(value: unknown): Array<{ id: string; name: string }> {
  if (!Array.isArray(value)) throw new Error("invalid_wrong_question_row");
  const concepts = value.map((item) => {
    if (!record(item) || !uuidV7(item.id) || typeof item.name !== "string") throw new Error("invalid_wrong_question_row");
    return { id: item.id, name: item.name };
  });
  return concepts;
}

function asIso(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("invalid_wrong_question_row");
  return date.toISOString();
}

function normalizeLimit(value: number | undefined) { const limit = value ?? 50; if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("invalid_wrong_question_limit"); return limit; }
function encodeCursor(value: Cursor) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function decodeCursor(value: string): Cursor { try { if (value.length > 2048) throw new Error(); const candidate: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); if (!record(candidate) || candidate.version !== 2 || typeof candidate.lastWrongAt !== "string" || Number.isNaN(Date.parse(candidate.lastWrongAt)) || !uuidV7(candidate.questionId)) throw new Error(); if(candidate.scopeKey!==undefined&&(typeof candidate.scopeKey!=='string'||!/^[a-f0-9]{64}$/.test(candidate.scopeKey)))throw Error();return { ...(candidate.scopeKey?{scopeKey:candidate.scopeKey as string}:{}),version: 2, lastWrongAt: candidate.lastWrongAt, questionId: candidate.questionId }; } catch { throw new Error("invalid_wrong_question_cursor"); } }
function assertUuidV7(value: string, code: string) { if (!uuidV7(value)) throw new Error(code); }
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
