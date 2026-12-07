import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime, TenantTransaction } from "@/db/postgres/runtime";
import { updateMastery, type MasteryState } from "@/features/mastery/mastery-algorithm";

type Actor = { learnerId: string; workspaceId: string };
type CompletionInput = { attemptId: string };

type EvidenceRow = {
  response_id: string;
  correctness: "correct" | "incorrect" | "partial" | "ungraded";
  duration_ms: number;
  hints_used: number;
  difficulty: 1 | 2 | 3 | 4 | 5;
  concept_id: string;
  weight: number;
  novelty: number;
};

type MasteryUpdate = {
  id: string;
  responseId: string;
  conceptId: string;
  beforeProbability: number;
  beforeEvidenceCount: number;
  afterProbability: number;
  evidenceWeight: number;
  algorithmVersion: "mastery-v1";
};

export function createAttemptCompletionModule(
  runtime: PostgresRuntime,
  options: { now?: () => Date; newId?: () => string } = {},
) {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? uuidv7;
  return {
    async complete(actor: Actor, input: CompletionInput): Promise<{
      status: "completed" | "replayed";
      attemptId: string;
      masteryUpdates: number;
    }> {
      validate(actor, input);
      return runtime.withTenant(actor, async ({ query }) => {
        const attempt = await query<{ status: "active" | "completed" | "abandoned" }>(
          "SELECT prepare_attempt_completion_v1($1,$2) AS status",
          [input.attemptId, actor.workspaceId],
        );
        const status = attempt.rows[0]?.status;
        if (!status) throw new Error("attempt_not_found");
        if (status === "completed") return { status: "replayed", attemptId: input.attemptId, masteryUpdates: 0 };
        if (status !== "active") throw new Error("attempt_not_completable");

        const evidence = await query<EvidenceRow>(
          `SELECT r.id AS response_id,r.correctness,r.duration_ms,r.hints_used,qv.difficulty,qc.concept_id,qc.weight,
                  mastery_response_novelty_v1(r.id) AS novelty
             FROM responses r
             JOIN question_versions qv ON qv.id=r.question_version_id AND qv.workspace_id=r.workspace_id
             JOIN question_concepts qc ON qc.question_version_id=r.question_version_id AND qc.workspace_id=r.workspace_id
            WHERE r.attempt_id=$1 AND r.workspace_id=$2 AND r.correctness <> 'ungraded'
            ORDER BY r.sequence,r.id,qc.concept_id`,
          [input.attemptId, actor.workspaceId],
        );
        const completedAt = now();
        if (!(completedAt instanceof Date) || Number.isNaN(completedAt.getTime())) throw new Error("invalid_attempt_completion_time");
        const updates = await buildUpdates(query, actor, evidence.rows, completedAt, newId);
        const result = await query<{ result: unknown }>(
          "SELECT complete_attempt_v1($1,$2,$3,$4::jsonb) AS result",
          [input.attemptId, actor.workspaceId, completedAt, JSON.stringify(updates)],
        );
        return parseResult(result.rows[0]?.result, input.attemptId);
      });
    },
  };
}

async function buildUpdates(
  query: TenantTransaction["query"],
  actor: Actor,
  evidence: EvidenceRow[],
  completedAt: Date,
  newId: () => string,
): Promise<MasteryUpdate[]> {
  const states = await query<{ concept_id: string; probability: number; evidence_count: number; last_evidence_at: Date | null }>(
    "SELECT concept_id,probability,evidence_count,last_evidence_at FROM mastery_states WHERE workspace_id=$1 AND learner_id=$2 AND concept_id=ANY($3::uuid[])",
    [actor.workspaceId, actor.learnerId, [...new Set(evidence.map((item) => item.concept_id))]],
  );
  const stateByConcept = new Map<string, MasteryState>(states.rows.map((state) => [state.concept_id, {
    probability: Number(state.probability),
    evidenceCount: Number(state.evidence_count),
    lastEvidenceAt: state.last_evidence_at ?? undefined,
  }]));
  return evidence.map((item) => {
    const before: MasteryState = stateByConcept.get(item.concept_id) ?? { probability: 0.35, evidenceCount: 0 };
    const after = updateMastery(before, {
      correct: item.correctness === "correct",
      hintsUsed: item.hints_used,
      difficulty: item.difficulty,
      durationMs: item.duration_ms,
      novelty: item.novelty,
      conceptWeight: item.weight,
      at: completedAt,
    });
    stateByConcept.set(item.concept_id, after);
    return {
      id: newId(),
      responseId: item.response_id,
      conceptId: item.concept_id,
      beforeProbability: before.probability,
      beforeEvidenceCount: before.evidenceCount,
      afterProbability: after.probability,
      evidenceWeight: item.weight,
      algorithmVersion: "mastery-v1",
    };
  });
}

function parseResult(value: unknown, attemptId: string) {
  if (!record(value)
    || (value.status !== "completed" && value.status !== "replayed")
    || value.attemptId !== attemptId
    || typeof value.masteryUpdates !== "number"
    || !Number.isSafeInteger(value.masteryUpdates)
    || value.masteryUpdates < 0) {
    throw new Error("invalid_attempt_completion_result");
  }
  return {
    status: value.status,
    attemptId,
    masteryUpdates: value.masteryUpdates,
  } as { status: "completed" | "replayed"; attemptId: string; masteryUpdates: number };
}

function validate(actor: Actor, input: CompletionInput) {
  if (!uuidV7(actor.learnerId)) throw new Error("invalid_attempt_completion_learner");
  if (!uuidV7(actor.workspaceId)) throw new Error("invalid_attempt_completion_workspace");
  if (!uuidV7(input.attemptId)) throw new Error("invalid_attempt_completion_id");
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
