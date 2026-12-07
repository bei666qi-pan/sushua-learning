import type { PostgresRuntime } from "@/db/postgres/runtime";

type Actor = { learnerId: string; workspaceId: string };
type AttemptMode = "practice" | "exam" | "review";
type AttemptStatus = "active" | "completed" | "abandoned";

export type AttemptSnapshot = {
  id: string;
  workspaceId: string;
  learnerId: string;
  mode: AttemptMode;
  status: AttemptStatus;
  clientKey: string;
};

export type CreateAttemptInput = {
  id: string;
  mode: AttemptMode;
  clientKey: string;
};

export function createAttemptWriteModule(runtime: PostgresRuntime, options: { newId?: () => string } = {}) {
  const newId = options.newId;
  return {
    async create(actor: Actor, input: CreateAttemptInput): Promise<{
      status: "created" | "replayed";
      attempt: AttemptSnapshot;
    }> {
      validate(actor, input);
      const candidateId = input.id || newId?.();
      if (!candidateId) throw new Error("invalid_attempt_id");
      return runtime.withTenant(actor, async ({ query }) => {
        const result = await query<{ result: unknown }>(
          "SELECT create_attempt_v1($1,$2,$3,$4) AS result",
          [candidateId, actor.workspaceId, input.mode, input.clientKey],
        );
        return parseResult(result.rows[0]?.result);
      });
    },
  };
}

function validate(actor: Actor, input: CreateAttemptInput) {
  if (!uuidV7(actor.learnerId)) throw new Error("invalid_attempt_learner");
  if (!uuidV7(actor.workspaceId)) throw new Error("invalid_attempt_workspace");
  if (!uuidV7(input.id)) throw new Error("invalid_attempt_id");
  if (input.mode !== "practice" && input.mode !== "exam" && input.mode !== "review") {
    throw new Error("invalid_attempt_mode");
  }
  if (!input.clientKey || input.clientKey.length > 200 || input.clientKey.trim() !== input.clientKey) {
    throw new Error("invalid_attempt_client_key");
  }
}

function parseResult(value: unknown): { status: "created" | "replayed"; attempt: AttemptSnapshot } {
  if (!record(value) || (value.status !== "created" && value.status !== "replayed") || !record(value.attempt)) {
    throw new Error("invalid_attempt_create_result");
  }
  const attempt = value.attempt;
  const { id, workspaceId, learnerId, mode, status, clientKey } = attempt;
  if (!uuidV7(id)
    || !uuidV7(workspaceId)
    || !uuidV7(learnerId)
    || (mode !== "practice" && mode !== "exam" && mode !== "review")
    || (status !== "active" && status !== "completed" && status !== "abandoned")
    || typeof clientKey !== "string") {
    throw new Error("invalid_attempt_create_result");
  }
  return { status: value.status, attempt: { id, workspaceId, learnerId, mode, status, clientKey } };
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
