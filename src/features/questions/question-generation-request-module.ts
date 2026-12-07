import {currentGenerationLocale} from '@/i18n/generation';
import {assertCapacityAvailable} from '../capacity/server';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { parseJobEnvelope, type JobEnvelope } from "@sushua/job-contracts";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import {requireSiteOrTaskConsent} from '../ai/site-consent';

type Actor = { learnerId: string; workspaceId: string };
type Budget = { maxCostFen?: number; maxTokens?: number };

export type QuestionGenerationScheduleInput = {
  sourceSelection?: import('./grounding-source-module').GroundingSource[];
  aiConsent?: {generation:boolean;independentValidation:boolean};
  documentVersionId: string;
  maxSourceCharacters: number;
  requestedCount: number;
  difficulty?:GenerationDifficulty;
  idempotencyKey: string;
  budget: Budget;
};

export type QuestionGenerationRequest = {
  jobId: string;
  documentVersionId: string;
  maxSourceCharacters: number;
  requestedCount: number;
  difficulty?:GenerationDifficulty;
};

type RawJob = Record<string, unknown>;

export function createQuestionGenerationRequestModule(runtime: PostgresRuntime, options: {
  now?: () => Date;
  newId?: () => string;
} = {}) {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? uuidv7;
  return {
    async schedule(actor: Actor, input: QuestionGenerationScheduleInput): Promise<{ status: "created" | "replayed"; job: JobEnvelope }> {
      validate(actor, input);
      await assertCapacityAvailable();
      const requestedAt = now();
      const requestHash = sha256(canonicalJson({...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {}),
        documentVersionId: input.documentVersionId,
        maxSourceCharacters: input.maxSourceCharacters,
        requestedCount: input.requestedCount,
        ...(input.difficulty===undefined?{}:{difficulty:input.difficulty}),
        budget: input.budget,
        ...(input.sourceSelection?{sourceSelection:input.sourceSelection}:{}),
        aiConsent: {generation:true,independentValidation:true},
      }));
      return runtime.withTenant(actor, async (transaction) => {
        try{await requireSiteOrTaskConsent(transaction,actor.learnerId,input.aiConsent?true:undefined);}
        catch(error){if(error instanceof Error&&error.message==='ai_consent_required')throw new Error('external_ai_consent_required');throw error;}
        const {query}=transaction;
        const result = await query<{ result: { status: "created" | "replayed"; job: RawJob } }>(
          "SELECT schedule_question_generation_v2($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12::jsonb) AS result",
          [newId(), newId(), input.documentVersionId, input.idempotencyKey, requestHash, input.maxSourceCharacters, input.requestedCount, JSON.stringify(input.budget), actor.learnerId, actor.workspaceId, requestedAt, JSON.stringify({generation:true,independentValidation:true})],
        );
        const row = result.rows[0]?.result;
        if (!row || (row.status !== "created" && row.status !== "replayed")) throw new Error("question_generation_schedule_no_result");
        if(row.status==='created'&&input.difficulty!==undefined)await query("SELECT set_generation_difficulty_v1($1,$2)",[row.job.id,input.difficulty]);
        if(row.status==='created'&&input.sourceSelection)await query('SELECT set_generation_sources_v1($1,$2::jsonb)',[row.job.id,JSON.stringify(input.sourceSelection)]);
        return { status: row.status, job: envelopeFromRaw(row.job) };
      });
    },
    async read(actor: Actor, jobId: string): Promise<QuestionGenerationRequest | undefined> {
      if (!uuidV7(actor.learnerId) || !uuidV7(actor.workspaceId) || !uuidV7(jobId)) throw new Error("invalid_question_generation_read");
      return runtime.withTenant(actor, async ({ query }) => {
        const result = await query<{ job_id: string; document_version_id: string; max_source_characters: number; requested_count: number; difficulty:GenerationDifficulty|null }>(
          `SELECT job_id,document_version_id,max_source_characters,requested_count,difficulty
             FROM question_generation_requests
            WHERE workspace_id=$1 AND job_id=$2`,
          [actor.workspaceId, jobId],
        );
        const row = result.rows[0];
        return row ? { jobId: row.job_id, documentVersionId: row.document_version_id, maxSourceCharacters: row.max_source_characters, requestedCount: row.requested_count,...(row.difficulty==null?{}:{difficulty:row.difficulty}) } : undefined;
      });
    },
  };
}

function validate(actor: Actor, input: QuestionGenerationScheduleInput) {
  if(input.difficulty!==undefined&&!isGenerationDifficulty(input.difficulty))throw Error("invalid_generation_difficulty");
  if (input.aiConsent!==undefined&&(!record(input.aiConsent) || typeof input.aiConsent.generation !== 'boolean' || typeof input.aiConsent.independentValidation !== 'boolean'
    || Object.keys(input.aiConsent).some(key=>key!=='generation' && key!=='independentValidation'))) throw new Error('invalid_question_generation_request');
  if (!uuidV7(actor.learnerId) || !uuidV7(actor.workspaceId) || !uuidV7(input.documentVersionId)) throw new Error("invalid_question_generation_id");
  if (!Number.isSafeInteger(input.maxSourceCharacters) || input.maxSourceCharacters < 1 || input.maxSourceCharacters > 20_000) throw new Error("invalid_question_generation_source_budget");
  if (!Number.isSafeInteger(input.requestedCount) || input.requestedCount < 1 || input.requestedCount > 50) throw new Error("invalid_question_generation_requested_count");
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error("invalid_question_generation_idempotency_key");
  if (!record(input.budget) || Object.keys(input.budget).some((key) => key !== "maxCostFen" && key !== "maxTokens")
    || (input.budget.maxCostFen !== undefined && (!Number.isFinite(input.budget.maxCostFen) || input.budget.maxCostFen < 0))
    || (input.budget.maxTokens !== undefined && (!Number.isSafeInteger(input.budget.maxTokens) || input.budget.maxTokens < 0))) throw new Error("invalid_question_generation_budget");
}

function envelopeFromRaw(row: RawJob): JobEnvelope {
  return parseJobEnvelope({ schemaVersion: row.schema_version, id: row.id, type: row.type, workspaceId: row.workspace_id, ...(row.learner_id ? { learnerId: row.learner_id } : {}), resourceId: row.resource_id, idempotencyKey: row.idempotency_key, traceId: row.trace_id, requestedAt: iso(row.requested_at), priority: row.priority, budget: row.budget, ...(row.checkpoint ? { checkpoint: row.checkpoint } : {}) });
}
function canonicalJson(value: unknown): string { if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value); if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`; if (!record(value)) throw new Error("invalid_question_generation_json"); return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`; }
function sha256(value: string) { return createHash("sha256").update(value).digest("hex"); }
function iso(value: unknown) { const date = value instanceof Date ? value : new Date(typeof value === "string" ? value : NaN); if (!Number.isFinite(date.getTime())) throw new Error("invalid_question_generation_job"); return date.toISOString(); }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
