import { createHash } from "node:crypto";
import { v7 as uuid } from "uuid";
import type { PostgresRuntime, TenantTransaction } from "@/db/postgres/runtime";
import { classroomTranscriptText } from "@/features/audio/asr-text";
import type { CourseActor } from "./store";
import type { TopicSpan, TranscriptTopic } from "./live-topic-model";
import {
  defaultTopicState,
  editTranscriptTopics,
  type TopicEdit,
  type TranscriptTopicState,
  type TranscriptTopicView,
} from "./transcript-topic-model";
import { readCourseBody } from "./request-body";

export const topicFingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function readTranscriptTopicState(
  tx: TenantTransaction,
  actor: CourseActor,
  sessionId: string,
  lock = false,
): Promise<TranscriptTopicState | undefined> {
  const row = (
    await tx.query<{ state: TranscriptTopicState | null }>(
      `SELECT s.transcript_topic_state AS state FROM course_sessions s
    JOIN workspaces w ON w.id=s.workspace_id AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL
    WHERE s.id=$1 AND s.workspace_id=$2 AND s.learner_id=$3 AND s.kind='classroom' ${lock ? "FOR UPDATE OF s" : ""}`,
      [sessionId, actor.workspaceId, actor.learnerId],
    )
  ).rows[0];
  if (!row) return undefined;
  if (row.state) return row.state;
  const legacy =
    (
      await tx.query<{ topics: TranscriptTopic[] }>(
        `SELECT checkpoint->'transcriptTopics' AS topics FROM course_work_items
    WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='live_questions' AND state='complete'
      AND jsonb_typeof(checkpoint->'transcriptTopics')='array' ORDER BY created_at DESC,id DESC LIMIT 1`,
        [sessionId, actor.workspaceId, actor.learnerId],
      )
    ).rows[0]?.topics ?? [];
  return defaultTopicState(legacy);
}

export async function readTopicSpans(
  tx: TenantTransaction,
  actor: CourseActor,
  sessionId: string,
  throughMs = 86400000,
): Promise<TopicSpan[]> {
  const spans = (
    await tx.query<TopicSpan>(
      `SELECT start_ms AS "startMs",end_ms AS "endMs",text_content AS text,sha256 AS "sourceFingerprint"
    FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state='ready' AND end_ms<=$4
    ORDER BY start_ms,end_ms LIMIT 30001`,
      [sessionId, actor.workspaceId, actor.learnerId, throughMs],
    )
  ).rows;
  if (
    spans.length > 30000 ||
    spans.reduce((sum, span) => sum + span.text.length, 0) > 2400000
  )
    throw Error("source_size_exceeded");
  return spans
    .map((span) => ({ ...span, text: classroomTranscriptText(span.text) }))
    .filter((span) => span.text);
}

export async function checkedTranscriptTopics(
  tx: TenantTransaction,
  actor: CourseActor,
  sessionId: string,
  topics: TranscriptTopic[],
) {
  if (!topics.length) return topics;
  const anchors = (
    await tx.query<{ startMs: number; sourceFingerprint: string }>(
      `SELECT start_ms AS "startMs",sha256 AS "sourceFingerprint"
    FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state='ready' AND start_ms=ANY($4::int[])`,
      [
        sessionId,
        actor.workspaceId,
        actor.learnerId,
        topics.map((topic) => topic.startMs),
      ],
    )
  ).rows;
  return topics.map((topic) =>
    anchors.some(
      (anchor) =>
        anchor.startMs === topic.startMs &&
        anchor.sourceFingerprint === topic.sourceFingerprint,
    )
      ? topic
      : { ...topic, title: "" },
  );
}

export async function topicSourcesCurrent(
  tx: TenantTransaction,
  actor: CourseActor,
  sessionId: string,
  spans: TopicSpan[],
) {
  const current = (
    await tx.query<TopicSpan>(
      `SELECT start_ms AS "startMs",end_ms AS "endMs",text_content AS text,sha256 AS "sourceFingerprint"
    FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state='ready' AND start_ms=ANY($4::int[])`,
      [
        sessionId,
        actor.workspaceId,
        actor.learnerId,
        spans.map((span) => span.startMs),
      ],
    )
  ).rows;
  return spans.every((span) =>
    current.some(
      (source) =>
        source.startMs === span.startMs &&
        source.endMs === span.endMs &&
        source.sourceFingerprint === span.sourceFingerprint &&
        classroomTranscriptText(source.text) === span.text,
    ),
  );
}

export async function transcriptTopicView(
  tx: TenantTransaction,
  actor: CourseActor,
  sessionId: string,
  state: TranscriptTopicState,
): Promise<TranscriptTopicView> {
  const work = state.regroupWorkId
    ? (
        await tx.query<{ state: string; error?: string }>(
          "SELECT state,error_code AS error FROM course_work_items WHERE id=$1 AND session_id=$2",
          [state.regroupWorkId, sessionId],
        )
      ).rows[0]
    : undefined;
  return {
    revision: state.revision,
    version: state.version ?? 0,
    structureRevision: state.structureRevision ?? 0,
    policy: state.policy,
    topics: await checkedTranscriptTopics(tx, actor, sessionId, state.topics),
    canUndo: !!state.undo,
    ...(state.regroupWorkId
      ? {
          regroup: {
            id: state.regroupWorkId,
            state: work?.state ?? "queued",
            error: work?.error,
          },
        }
      : {}),
  };
}

export async function saveTranscriptTopicState(
  tx: TenantTransaction,
  sessionId: string,
  state: TranscriptTopicState,
) {
  const saved = { ...state, version: (state.version ?? 0) + 1 };
  await tx.query(
    "UPDATE course_sessions SET transcript_topic_state=$2,revision=revision+1,updated_at=now() WHERE id=$1",
    [sessionId, JSON.stringify(saved)],
  );
  return saved;
}

export async function transcriptTopicRoute(
  request: Request,
  runtime: PostgresRuntime,
  actor: CourseActor,
  sessionId: string,
) {
  if (request.method === "GET")
    return runtime.withTenant(actor, async (tx) => {
      const requestedMutation = new URL(request.url).searchParams.get(
        "mutationId",
      );
      let confirmedMutationId: string | undefined;
      const state = await readTranscriptTopicState(
        tx,
        actor,
        sessionId,
        !!requestedMutation,
      );
      if (!state) throw Error("not_found");
      if (requestedMutation) {
        if (
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
            requestedMutation,
          )
        )
          throw Error("invalid_request");
        if (
          (
            await tx.query(
              "SELECT mutation_id FROM course_transcript_topic_mutations WHERE session_id=$1 AND mutation_id=$2",
              [sessionId, requestedMutation],
            )
          ).rows.length
        )
          confirmedMutationId = requestedMutation;
      }
      return {
        learnerId: actor.learnerId,
        confirmedMutationId,
        ...(await transcriptTopicView(tx, actor, sessionId, state)),
      };
    });
  if (request.method !== "POST") throw Error("invalid_request");
  if (request.headers.get("x-expected-learner-id") !== actor.learnerId)
    throw Error("learner_changed");
  const body = JSON.parse(
    (await readCourseBody(request, 8192)).toString("utf8"),
  ) as TopicEdit & { revision: number };
  const mutationId = request.headers.get("idempotency-key");
  if (
    !body ||
    !["policy", "rename", "merge", "split", "undo"].includes(body.action) ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 0 ||
    !mutationId ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      mutationId,
    ) ||
    (body.action === "policy" &&
      body.regroup !== undefined &&
      typeof body.regroup !== "boolean")
  )
    throw Error("invalid_request");
  if (
    ("topicId" in body &&
      (typeof body.topicId !== "string" || body.topicId.length > 200)) ||
    (body.action === "split" &&
      (!Number.isSafeInteger(body.startMs) ||
        body.startMs < 0 ||
        (body.title !== undefined && typeof body.title !== "string")))
  )
    throw Error("invalid_request");
  const hash = topicFingerprint(body);
  const result = await runtime.withTenant(actor, async (tx) => {
    const state = await readTranscriptTopicState(tx, actor, sessionId, true);
    if (!state) throw Error("not_found");
    const prior = (
      await tx.query<{ request_hash: string }>(
        "SELECT request_hash FROM course_transcript_topic_mutations WHERE session_id=$1 AND mutation_id=$2",
        [sessionId, mutationId],
      )
    ).rows[0];
    if (prior) {
      if (prior.request_hash !== hash) throw Error("idempotency_conflict");
      return {
        learnerId: actor.learnerId,
        ...(await transcriptTopicView(tx, actor, sessionId, state)),
      };
    }
    if (state.revision !== body.revision) throw Error("version_conflict");
    const spans =
      body.action === "split" ? await readTopicSpans(tx, actor, sessionId) : [];
    if ("topicId" in body) {
      const topic = state.topics.find((item) => item.id === body.topicId);
      if (
        !topic ||
        (await checkedTranscriptTopics(tx, actor, sessionId, [topic]))[0]
          .title !== topic.title
      )
        throw Error("source_stale");
    }
    const next = editTranscriptTopics(state, body, spans, mutationId);
    if (body.action === "policy" && body.regroup) {
      if (
        !(
          await tx.query(
            "SELECT r.id FROM classroom_records r JOIN course_sessions s ON s.id=r.id WHERE r.id=$1 AND s.state<>'cancelled'",
            [sessionId],
          )
        ).rows.length
      )
        throw Error("task_unavailable");
      if (
        (
          await tx.query(
            "SELECT id FROM course_work_items WHERE session_id=$1 AND kind='live_questions' AND state<>'complete' AND error_code='teacher_generation_uncertain' LIMIT 1",
            [sessionId],
          )
        ).rows.length
      )
        throw Error("teacher_generation_uncertain");
      if (
        !(await readTopicSpans(tx, actor, sessionId).then(
          (items) => items.length,
        ))
      )
        throw Error("sources_not_ready");
      next.regroupWorkId = uuid();
    }
    const saved = await saveTranscriptTopicState(tx, sessionId, next);
    await tx.query(
      "INSERT INTO course_transcript_topic_mutations(session_id,mutation_id,request_hash) VALUES($1,$2,$3)",
      [sessionId, mutationId, hash],
    );
    return {
      learnerId: actor.learnerId,
      ...(await transcriptTopicView(tx, actor, sessionId, saved)),
    };
  });
  // A durable request can wait behind an in-flight analysis without replaying it.
  await (
    await import("./live-question-store")
  ).queueLiveQuestions(runtime, actor, sessionId);
  return result;
}
