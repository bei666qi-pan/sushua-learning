import { v7 as uuidv7 } from "uuid";

import type { PostgresRuntime } from "@/db/postgres/runtime";

export type ExplanationGenerationAuditStart = {
  jobId: string;
  expectedAttempt: number;
  generationId: string;
  provider: string;
  model: string;
  promptVersion: string;
  inputHash: string;
  settings: ExplanationGenerationAuditSettings;
};

export type ExplanationGenerationAuditSettings = {
  strictGrounding: true;
  mode: "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic";
  maxSourceCharacters?: number;
};

export type ExplanationGenerationAudit = {
  status: "started" | "replayed";
  generationId: string;
  jobId: string;
  workspaceId: string;
  learnerId: string;
  attempt: number;
};

export type ExplanationGenerationAuditFinish = {
  jobId: string;
  expectedAttempt: number;
  generationId: string;
  usageId: string;
  status: "succeeded" | "failed" | "cancelled";
  schemaValid: boolean;
  grounded: boolean;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cost: string;
  currency: string;
  latencyMs: number;
  providerRequestId: string | null;
  errorCode: string | null;
  unitRates: Record<string, unknown>;
};

export type ExplanationGenerationAuditFinishResult = Omit<ExplanationGenerationAudit, "status"> & {
  status: "completed" | "replayed";
};

export function createExplanationGenerationAuditModule(runtime: PostgresRuntime) {
  return {
    async start(input: ExplanationGenerationAuditStart): Promise<ExplanationGenerationAudit> {
      validateStart(input);
      return runtime.withTenant({ learnerId: uuidv7() }, async ({ query }) => {
        const result = await query<{ result: unknown }>(
          "SELECT start_explanation_generation_audit_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb) AS result",
          [input.jobId, input.expectedAttempt, input.generationId, input.provider, input.model, input.promptVersion, input.inputHash, JSON.stringify(input.settings)],
        );
        return parseStart(result.rows[0]?.result);
      });
    },
    async finish(input: ExplanationGenerationAuditFinish): Promise<ExplanationGenerationAuditFinishResult> {
      validateFinish(input);
      return runtime.withTenant({ learnerId: uuidv7() }, async ({ query }) => {
        const result = await query<{ result: unknown }>(
          "SELECT finish_explanation_generation_audit_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::numeric,$12,$13,$14,$15,$16::jsonb) AS result",
          [input.jobId, input.expectedAttempt, input.generationId, input.usageId, input.status, input.schemaValid, input.grounded, input.inputTokens, input.cachedTokens, input.outputTokens, input.cost, input.currency, input.latencyMs, input.providerRequestId, input.errorCode, JSON.stringify(input.unitRates)],
        );
        return parseFinish(result.rows[0]?.result);
      });
    },
  };
}

function validateStart(input: ExplanationGenerationAuditStart) {
  if (!uuid(input.jobId) || !uuid(input.generationId) || !Number.isSafeInteger(input.expectedAttempt) || input.expectedAttempt < 1 || input.expectedAttempt > 10
    || !text(input.provider, 120) || !text(input.model, 240) || !text(input.promptVersion, 120) || !/^[0-9a-f]{64}$/.test(input.inputHash)
    || !safeSettings(input.settings)) {
    throw new Error("invalid_explanation_generation_audit");
  }
}

function validateFinish(input: ExplanationGenerationAuditFinish) {
  if (!uuid(input.jobId) || !uuid(input.generationId) || !uuid(input.usageId) || !Number.isSafeInteger(input.expectedAttempt) || input.expectedAttempt < 1 || input.expectedAttempt > 10
    || !(["succeeded", "failed", "cancelled"] as const).includes(input.status) || !Number.isSafeInteger(input.inputTokens) || input.inputTokens < 0
    || !Number.isSafeInteger(input.cachedTokens) || input.cachedTokens < 0 || !Number.isSafeInteger(input.outputTokens) || input.outputTokens < 0
    || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(input.cost) || !/^[A-Z]{3}$/.test(input.currency)
    || !Number.isSafeInteger(input.latencyMs) || input.latencyMs < 0 || !record(input.unitRates)
    || (input.providerRequestId !== null && !text(input.providerRequestId, 500))
    || (input.errorCode !== null && !/^[a-z][a-z0-9_.-]{0,119}$/.test(input.errorCode))
    || (input.status === "succeeded" && (!input.schemaValid || !input.grounded || input.errorCode !== null))) {
    throw new Error("invalid_explanation_generation_audit_finish");
  }
}

function parseStart(value: unknown): ExplanationGenerationAudit {
  if (!record(value) || (value.status !== "started" && value.status !== "replayed") || !uuid(value.generationId) || !uuid(value.jobId)
    || !uuid(value.workspaceId) || !uuid(value.learnerId) || !Number.isSafeInteger(value.attempt)) {
    throw new Error("invalid_explanation_generation_audit_result");
  }
  return { status: value.status, generationId: value.generationId, jobId: value.jobId, workspaceId: value.workspaceId, learnerId: value.learnerId, attempt: value.attempt as number };
}

function parseFinish(value: unknown): ExplanationGenerationAuditFinishResult {
  if (!record(value) || (value.status !== "completed" && value.status !== "replayed") || !uuid(value.generationId) || !uuid(value.jobId)
    || !uuid(value.workspaceId) || !uuid(value.learnerId) || !Number.isSafeInteger(value.attempt)) {
    throw new Error("invalid_explanation_generation_audit_finish_result");
  }
  return { status: value.status, generationId: value.generationId, jobId: value.jobId, workspaceId: value.workspaceId, learnerId: value.learnerId, attempt: value.attempt as number };
}

function safeSettings(value: unknown): value is ExplanationGenerationAuditSettings {
  if (!record(value) || !sameKeys(value, ["strictGrounding", "mode", "maxSourceCharacters"]) || value.strictGrounding !== true
    || !(["hint", "concise", "step_by_step", "distractors", "simpler", "example", "mnemonic"] as const).includes(value.mode as ExplanationGenerationAuditSettings["mode"])) {
    return false;
  }
  const maximum = value.maxSourceCharacters;
  return maximum === undefined || (typeof maximum === "number" && Number.isSafeInteger(maximum) && maximum >= 1 && maximum <= 20_000);
}

function sameKeys(value: Record<string, unknown>, allowed: string[]) { return Object.keys(value).every((key) => allowed.includes(key)); }
function text(value: string, maximum: number) { return value.trim().length > 0 && value.length <= maximum; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuid(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
