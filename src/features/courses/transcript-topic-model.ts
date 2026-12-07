import {
  LIVE_TOPIC_SCHEMA,
  parseLiveTopics,
  type LiveTopicInput,
  type TopicSpan,
  type TranscriptTopic,
} from "./live-topic-model";

export type TopicPolicy = {
  pace: "coarse" | "balanced" | "fine";
  guidance: string;
};
type TopicSnapshot = {
  topics: TranscriptTopic[];
  policy: TopicPolicy;
  throughMs: number;
  appliedTopicIds: string[];
  mergedRanges?: Array<{ startMs: number; endMs: number }>;
};
export type TranscriptTopicState = {
  revision: number;
  version?: number;
  structureRevision?: number;
  policy: TopicPolicy;
  topics: TranscriptTopic[];
  summary: string;
  analyzedThroughMs?: number;
  pending?: TranscriptTopic & { observedThroughMs: number };
  undo?: TopicSnapshot;
  regroupWorkId?: string;
  mergedRanges?: Array<{ startMs: number; endMs: number }>;
};
export type TranscriptTopicView = {
  revision: number;
  version: number;
  structureRevision: number;
  policy: TopicPolicy;
  topics: TranscriptTopic[];
  canUndo: boolean;
  regroup?: { id: string; state: string; error?: string };
};
export type TopicEdit =
  | { action: "policy"; policy: TopicPolicy; regroup?: boolean }
  | { action: "rename"; topicId: string; title: string }
  | { action: "merge"; topicId: string }
  | { action: "split"; topicId: string; startMs: number; title?: string }
  | { action: "undo" };
type TopicAnalysis = {
  topics?: unknown;
  topicSummary?: unknown;
  pendingDecision?: unknown;
};

export const TOPIC_ANALYSIS_PROPERTIES = {
  topics: LIVE_TOPIC_SCHEMA,
  topicSummary: { type: "string", maxLength: 500 },
  pendingDecision: { type: "string", enum: ["confirm", "discard", "keep"] },
};
export const defaultTopicState = (
  topics: TranscriptTopic[] = [],
): TranscriptTopicState => ({
  revision: 0,
  policy: { pace: "coarse", guidance: "" },
  topics,
  summary: "",
});

export function parseTopicPolicy(value: unknown): TopicPolicy {
  if (!value || typeof value !== "object") throw Error("invalid_request");
  const policy = value as TopicPolicy;
  if (
    !["coarse", "balanced", "fine"].includes(policy.pace) ||
    typeof policy.guidance !== "string" ||
    policy.guidance.length > 500
  )
    throw Error("invalid_request");
  return { pace: policy.pace, guidance: policy.guidance.trim() };
}

/** Confirm coarse boundaries only after a later window supplies independent context. */
export function advanceTranscriptTopics(
  state: TranscriptTopicState,
  input: LiveTopicInput,
  output: TopicAnalysis,
  workId: string,
  flush = false,
): TranscriptTopicState {
  if ((input.revision ?? 0) !== state.revision) return state;
  const topics = state.topics.map((topic) => ({ ...topic }));
  const next: TranscriptTopicState = {
    ...state,
    topics,
    analyzedThroughMs: input.throughMs,
    summary:
      typeof output.topicSummary === "string"
        ? output.topicSummary.slice(0, 500)
        : state.summary,
  };
  const proposed = parseLiveTopics(
    output.topics ?? [],
    { ...input, topics },
    workId,
  ).filter((topic) => topic.id.startsWith(workId + ":"));
  const append = (topic: TranscriptTopic) => {
    const previous = topics.at(-1);
    if (previous && topic.startMs <= previous.startMs) return;
    if (previous) previous.endMs = topic.startMs;
    topics.push({ ...topic, endMs: input.throughMs });
  };
  const pending = state.pending;
  if (
    pending &&
    output.pendingDecision === "confirm" &&
    (flush || input.afterMs >= pending.observedThroughMs)
  ) {
    append(pending);
    delete next.pending;
  } else if (output.pendingDecision === "discard" || flush) delete next.pending;
  for (const topic of proposed) {
    if (topic.startMs <= (topics.at(-1)?.startMs ?? -1)) continue;
    if (
      state.mergedRanges?.some(
        (range) => topic.startMs > range.startMs && topic.startMs < range.endMs,
      )
    )
      continue;
    if (!topics.length || state.policy.pace !== "coarse" || flush) {
      append(topic);
      delete next.pending;
    } else {
      next.pending = { ...topic, observedThroughMs: input.throughMs };
      break;
    }
  }
  if (topics.length)
    topics.at(-1)!.endMs = Math.max(topics.at(-1)!.endMs, input.throughMs);
  return next;
}

export function topicSnapshot(state: TranscriptTopicState): TopicSnapshot {
  return {
    topics: state.topics.map((topic) => ({ ...topic })),
    policy: { ...state.policy },
    throughMs: state.topics.at(-1)?.endMs ?? 0,
    appliedTopicIds: state.topics.map((topic) => topic.id),
    mergedRanges: state.mergedRanges,
  };
}

/** Edits change the directory only. Original audio and transcript spans stay addressable. */
export function editTranscriptTopics(
  state: TranscriptTopicState,
  edit: TopicEdit,
  spans: TopicSpan[],
  mutationId: string,
): TranscriptTopicState {
  const next: TranscriptTopicState = {
    ...state,
    revision: state.revision + 1,
    structureRevision:
      (state.structureRevision ?? 0) + (edit.action === "policy" ? 0 : 1),
    topics: state.topics.map((topic) => ({ ...topic })),
    undo: topicSnapshot(state),
  };
  delete next.pending;
  delete next.regroupWorkId;
  if (edit.action === "policy") {
    next.policy = parseTopicPolicy(edit.policy);
    return next;
  }
  if (edit.action === "undo") {
    if (!state.undo) throw Error("version_conflict");
    const throughMs = state.topics.at(-1)?.endMs ?? 0;
    const previousIds = new Set([
      ...state.undo.appliedTopicIds,
      ...state.undo.topics.map((topic) => topic.id),
    ]);
    const later = state.topics.filter((topic) => !previousIds.has(topic.id));
    next.topics = [
      ...new Map(
        [...later, ...state.undo.topics].map((topic) => [
          topic.startMs,
          { ...topic },
        ]),
      ).values(),
    ].sort((left, right) => left.startMs - right.startMs);
    next.topics.forEach((topic, index) => {
      topic.endMs =
        next.topics[index + 1]?.startMs ?? Math.max(throughMs, topic.endMs);
    });
    next.policy = { ...state.undo.policy };
    next.mergedRanges = state.undo.mergedRanges;
    next.summary = "";
    delete next.undo;
    return next;
  }
  const index = next.topics.findIndex((topic) => topic.id === edit.topicId),
    topic = next.topics[index];
  if (!topic) throw Error("source_stale");
  if (edit.action === "rename") {
    if (
      typeof edit.title !== "string" ||
      !edit.title.trim() ||
      edit.title.length > 48
    )
      throw Error("invalid_request");
    topic.title = edit.title.trim();
    topic.manualTitle = true;
  } else if (edit.action === "merge") {
    if (index === 0) throw Error("invalid_request");
    next.mergedRanges = [
      ...(state.mergedRanges ?? []),
      { startMs: next.topics[index - 1].startMs, endMs: topic.endMs },
    ];
    next.topics[index - 1].endMs = topic.endMs;
    next.topics.splice(index, 1);
  } else {
    const last = next.topics.at(-1);
    if (last)
      last.endMs = Math.max(last.endMs, ...spans.map((span) => span.endMs));
    const anchor = spans.find((span) => span.startMs === edit.startMs);
    if (
      !anchor ||
      anchor.startMs <= topic.startMs ||
      anchor.startMs >= topic.endMs
    )
      throw Error("source_stale");
    const title = edit.title?.trim() || topic.title;
    if (title.length > 48) throw Error("invalid_request");
    const following = {
      id: `manual:${mutationId}`,
      title,
      startMs: anchor.startMs,
      endMs: topic.endMs,
      sourceFingerprint: anchor.sourceFingerprint,
      manualBoundary: true,
      manualTitle: !!edit.title?.trim(),
    };
    topic.endMs = anchor.startMs;
    next.topics.splice(index + 1, 0, following);
    next.undo!.appliedTopicIds.push(following.id);
  }
  return next;
}

export function preserveManualTopics(
  proposed: TranscriptTopic[],
  previous: TranscriptTopic[],
  mergedRanges: Array<{ startMs: number; endMs: number }> = [],
): TranscriptTopic[] {
  const result = proposed
    .filter(
      (topic) =>
        !mergedRanges.some(
          (range) =>
            topic.startMs > range.startMs && topic.startMs < range.endMs,
        ),
    )
    .map((topic) => ({ ...topic }));
  for (const manual of previous.filter(
    (topic) => topic.manualTitle || topic.manualBoundary,
  )) {
    const exact = result.find((topic) => topic.startMs === manual.startMs);
    if (exact)
      Object.assign(exact, {
        id: manual.id,
        ...(manual.manualTitle
          ? { title: manual.title, manualTitle: true }
          : {}),
        ...(manual.manualBoundary ? { manualBoundary: true } : {}),
      });
    else result.push({ ...manual });
  }
  result.sort((left, right) => left.startMs - right.startMs);
  const endMs = Math.max(
    0,
    ...proposed.map((topic) => topic.endMs),
    ...previous.map((topic) => topic.endMs),
  );
  result.forEach((topic, index) => {
    topic.endMs = result[index + 1]?.startMs ?? endMs;
  });
  return result;
}
