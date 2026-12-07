import {currentGenerationLocale} from '@/i18n/generation';
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { parseJobEnvelope, type JobEnvelope } from "@sushua/job-contracts";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import {requireSiteOrTaskConsent} from '../ai/site-consent';

type Actor = { learnerId: string; workspaceId: string };
type Mode = "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic";
type Budget = { maxCostFen?: number; maxTokens?: number };

export type ExplanationGenerationScheduleInput = { questionVersionId: string; mode: Mode; maxSourceCharacters: number; idempotencyKey: string; budget: Budget };
export type ExplanationGenerationRequest = { jobId: string; questionVersionId: string; mode: Mode; maxSourceCharacters: number };
type RawJob = Record<string, unknown>;

export function createExplanationGenerationRequestModule(runtime: PostgresRuntime, options: { now?: () => Date; newId?: () => string } = {}) {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? uuidv7;
  return {
    async schedule(actor: Actor, input: ExplanationGenerationScheduleInput): Promise<{ status: "created" | "replayed"; job: JobEnvelope }> {
      validate(actor, input);
      const requestHash = sha256(canonicalJson({...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {}), questionVersionId: input.questionVersionId, mode: input.mode, maxSourceCharacters: input.maxSourceCharacters, budget: input.budget }));
      return runtime.withTenant(actor, async (transaction) => {
        await requireSiteOrTaskConsent(transaction,actor.learnerId,undefined);
        const {query}=transaction;
        const result = await query<{ result: { status: "created" | "replayed"; job: RawJob } }>(
          "SELECT schedule_explanation_generation_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11) AS result",
          [newId(), newId(), input.questionVersionId, input.idempotencyKey, requestHash, input.mode, input.maxSourceCharacters, JSON.stringify(input.budget), actor.learnerId, actor.workspaceId, now()],
        );
        const row = result.rows[0]?.result;
        if (!row || (row.status !== "created" && row.status !== "replayed")) throw new Error("explanation_generation_schedule_no_result");
        return { status: row.status, job: envelopeFromRaw(row.job) };
      });
    },
    async read(actor: Actor, jobId: string): Promise<ExplanationGenerationRequest | undefined> {
      if (!uuid(actor.learnerId) || !uuid(actor.workspaceId) || !uuid(jobId)) throw new Error("invalid_explanation_generation_read");
      return runtime.withTenant(actor, async ({ query }) => {
        const result = await query<{ job_id: string; question_version_id: string; mode: Mode; max_source_characters: number }>(
          "SELECT job_id,question_version_id,mode,max_source_characters FROM explanation_generation_requests WHERE workspace_id=$1 AND job_id=$2",
          [actor.workspaceId, jobId],
        );
        const row = result.rows[0];
        return row ? { jobId: row.job_id, questionVersionId: row.question_version_id, mode: row.mode, maxSourceCharacters: row.max_source_characters } : undefined;
      });
    },
  };
}

function validate(actor: Actor, input: ExplanationGenerationScheduleInput) {
  if (!uuid(actor.learnerId) || !uuid(actor.workspaceId) || !uuid(input.questionVersionId)) throw new Error("invalid_explanation_generation_id");
  if (!(MODES as readonly string[]).includes(input.mode)) throw new Error("invalid_explanation_generation_mode");
  if (!Number.isSafeInteger(input.maxSourceCharacters) || input.maxSourceCharacters < 1 || input.maxSourceCharacters > 20_000) throw new Error("invalid_explanation_generation_source_budget");
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error("invalid_explanation_generation_idempotency_key");
  if (!record(input.budget) || Object.keys(input.budget).some((key) => key !== "maxCostFen" && key !== "maxTokens")
    || (input.budget.maxCostFen !== undefined && (!Number.isFinite(input.budget.maxCostFen) || input.budget.maxCostFen < 0))
    || (input.budget.maxTokens !== undefined && (!Number.isSafeInteger(input.budget.maxTokens) || input.budget.maxTokens < 0))) throw new Error("invalid_explanation_generation_budget");
}

const MODES = ["hint", "concise", "step_by_step", "distractors", "simpler", "example", "mnemonic"] as const;
function envelopeFromRaw(row: RawJob): JobEnvelope { return parseJobEnvelope({ schemaVersion: row.schema_version, id: row.id, type: row.type, workspaceId: row.workspace_id, ...(row.learner_id ? { learnerId: row.learner_id } : {}), resourceId: row.resource_id, idempotencyKey: row.idempotency_key, traceId: row.trace_id, requestedAt: iso(row.requested_at), priority: row.priority, budget: row.budget, ...(row.checkpoint ? { checkpoint: row.checkpoint } : {}) }); }
function canonicalJson(value: unknown): string { if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value); if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`; if (!record(value)) throw new Error("invalid_explanation_generation_json"); return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`; }
function sha256(value: string) { return createHash("sha256").update(value).digest("hex"); }
function iso(value: unknown) { const date = value instanceof Date ? value : new Date(typeof value === "string" ? value : NaN); if (!Number.isFinite(date.getTime())) throw new Error("invalid_explanation_generation_job"); return date.toISOString(); }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function uuid(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
