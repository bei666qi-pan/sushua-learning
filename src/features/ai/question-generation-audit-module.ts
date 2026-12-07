import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import type {ModelInvocationReference} from './model-provider';

export type QuestionGenerationAuditStart = {
  jobId: string;
  expectedAttempt: number;
  generationId: string;
  provider: string;
  model: string;
  promptVersion: string;
  inputHash: string;
  settings: Record<string, unknown>;
};

export type QuestionGenerationAudit = {
  status: "started" | "replayed";
  generationId: string;
  jobId: string;
  workspaceId: string;
  learnerId: string;
  attempt: number;
};

export type QuestionGenerationAuditFinish = {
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

export type QuestionGenerationAuditFinishResult = Omit<QuestionGenerationAudit, "status"> & { status: "completed" | "replayed" };

export type BoundQuestionGenerationAuditFinish=Pick<QuestionGenerationAuditFinish,
  'jobId'|'expectedAttempt'|'generationId'|'usageId'|'status'|'schemaValid'|'grounded'|'latencyMs'|'errorCode'>
  &{invocation:ModelInvocationReference};

export function createQuestionGenerationAuditModule(runtime: PostgresRuntime) {
  return {
    async bindInvocation(input:Pick<BoundQuestionGenerationAuditFinish,'jobId'|'expectedAttempt'|'generationId'|'invocation'>):Promise<{generationId:string}>{
      if(!uuidV7(input.jobId)||!uuidV7(input.generationId)||!Number.isInteger(input.expectedAttempt)
        ||input.expectedAttempt<1||input.expectedAttempt>10||!record(input.invocation)
        ||input.invocation.schemaVersion!==1||!uuidV7(input.invocation.reservationId)
        ||!/^[a-f0-9]{64}$/.test(input.invocation.inputHash)) throw new Error('invalid_question_audit_binding');
      const generationId=input.generationId;
      const args=[input.jobId,input.expectedAttempt,input.invocation.reservationId,input.invocation.inputHash,generationId];
      return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        await query("SET LOCAL statement_timeout='5s'");
        const response=await query<{result:unknown}>('SELECT bind_settled_model_invocation_v1($1,$2,$3,$4,$5) AS result',args);
        const result=response.rows[0]?.result;
        if(!record(result)||result.generationId!==generationId||result.reservationId!==args[2]||result.inputHash!==args[3]){
          throw new Error('invalid_question_audit_binding_result');
        }
        return {generationId};
      });
    },
    async finishBound(input:BoundQuestionGenerationAuditFinish):Promise<QuestionGenerationAuditFinishResult>{
      validateBoundFinish(input);
      // Snapshot before acquiring a pooled connection; no caller prices or raw
      // source text cross this boundary. SQL rechecks the authoritative binding.
      const args=[input.jobId,input.expectedAttempt,input.invocation.reservationId,input.invocation.inputHash,
        input.generationId,input.usageId,input.status,input.schemaValid,input.grounded,input.latencyMs,input.errorCode];
      return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        await query("SET LOCAL statement_timeout='5s'");
        const result=await query<{result:unknown}>(
          'SELECT finish_bound_question_generation_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',args);
        return parseFinish(result.rows[0]?.result);
      });
    },
    async start(input: QuestionGenerationAuditStart): Promise<QuestionGenerationAudit> {
      validate(input);
      const excludedQuestions = input.settings.excludedQuestions;
      const historySummary = Array.isArray(excludedQuestions) ? {
        excludedQuestionCount: excludedQuestions.length,
        excludedQuestionsHash: createHash('sha256').update(JSON.stringify(excludedQuestions)).digest('hex'),
      } : {};
      return runtime.withTenant({ learnerId: uuidv7() }, async ({ query }) => {
        // Use PostgreSQL's byte count and preserve existing small settings for replay.
        const result = await query<{ result: unknown }>(
          `WITH metadata AS (SELECT $8::jsonb AS settings)
           SELECT start_question_generation_audit_v2($1,$2,$3,$4,$5,$6,$7,
             CASE WHEN octet_length(settings::text)>4096 AND jsonb_typeof(settings->'excludedQuestions')='array'
               THEN (settings-'excludedQuestions')||$9::jsonb
               ELSE settings END) AS result FROM metadata`,
          [input.jobId, input.expectedAttempt, input.generationId, input.provider, input.model, input.promptVersion, input.inputHash, JSON.stringify(input.settings), JSON.stringify(historySummary)],
        );
        return parse(result.rows[0]?.result);
      });
    },
    async finish(input: QuestionGenerationAuditFinish): Promise<QuestionGenerationAuditFinishResult> {
      validateFinish(input);
      return runtime.withTenant({ learnerId: uuidv7() }, async ({ query }) => {
        const result = await query<{ result: unknown }>(
          "SELECT finish_question_generation_audit_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::numeric,$12,$13,$14,$15,$16::jsonb) AS result",
          [input.jobId, input.expectedAttempt, input.generationId, input.usageId, input.status, input.schemaValid, input.grounded, input.inputTokens, input.cachedTokens, input.outputTokens, input.cost, input.currency, input.latencyMs, input.providerRequestId, input.errorCode, JSON.stringify(input.unitRates)],
        );
        return parseFinish(result.rows[0]?.result);
      });
    },
  };
}

function validateBoundFinish(input:BoundQuestionGenerationAuditFinish){
  const ref=input.invocation;
  if(!uuidV7(input.jobId)||!uuidV7(input.generationId)||!uuidV7(input.usageId)
    ||!Number.isInteger(input.expectedAttempt)||input.expectedAttempt<1||input.expectedAttempt>10
    ||!record(ref)||ref.schemaVersion!==1||!uuidV7(ref.reservationId)||! /^[a-f0-9]{64}$/.test(ref.inputHash)
    ||!['succeeded','failed','cancelled'].includes(input.status)
    ||typeof input.schemaValid!=='boolean'||typeof input.grounded!=='boolean'
    ||!Number.isSafeInteger(input.latencyMs)||input.latencyMs<0
    ||(input.errorCode!==null&&!/^[a-z][a-z0-9_.-]{0,119}$/.test(input.errorCode))
    ||(input.status==='succeeded'&&(!input.schemaValid||!input.grounded||input.errorCode!==null))){
    throw new Error('invalid_bound_question_audit_finish');
  }
}

function validate(input: QuestionGenerationAuditStart) {
  if (!uuidV7(input.jobId) || !uuidV7(input.generationId) || !Number.isSafeInteger(input.expectedAttempt) || input.expectedAttempt < 1 || input.expectedAttempt > 10) {
    throw new Error("invalid_question_generation_audit_identity");
  }
  if (!text(input.provider, 120) || !text(input.model, 240) || !text(input.promptVersion, 120) || !/^[0-9a-f]{64}$/.test(input.inputHash)) {
    throw new Error("invalid_question_generation_audit_metadata");
  }
  if (!record(input.settings)) throw new Error("invalid_question_generation_audit_settings");
}

function parse(value: unknown): QuestionGenerationAudit {
  if (!record(value) || (value.status !== "started" && value.status !== "replayed") || !uuidV7(value.generationId) || !uuidV7(value.jobId)
    || !uuidV7(value.workspaceId) || !uuidV7(value.learnerId) || !Number.isSafeInteger(value.attempt)) {
    throw new Error("invalid_question_generation_audit_result");
  }
  return { status: value.status, generationId: value.generationId, jobId: value.jobId, workspaceId: value.workspaceId, learnerId: value.learnerId, attempt: value.attempt as number };
}

function validateFinish(input: QuestionGenerationAuditFinish) {
  if (!uuidV7(input.jobId) || !uuidV7(input.generationId) || !uuidV7(input.usageId) || !Number.isSafeInteger(input.expectedAttempt) || input.expectedAttempt < 1 || input.expectedAttempt > 10) {
    throw new Error("invalid_question_generation_audit_finish_identity");
  }
  if (!(["succeeded", "failed", "cancelled"] as const).includes(input.status) || !Number.isSafeInteger(input.inputTokens) || input.inputTokens < 0
    || !Number.isSafeInteger(input.cachedTokens) || input.cachedTokens < 0 || !Number.isSafeInteger(input.outputTokens) || input.outputTokens < 0
    || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(input.cost) || !/^[A-Z]{3}$/.test(input.currency)
    || !Number.isSafeInteger(input.latencyMs) || input.latencyMs < 0 || !record(input.unitRates)
    || (input.providerRequestId !== null && !text(input.providerRequestId, 500))
    || (input.errorCode !== null && !/^[a-z][a-z0-9_.-]{0,119}$/.test(input.errorCode))
    || (input.status === "succeeded" && (!input.schemaValid || !input.grounded || input.errorCode !== null))) {
    throw new Error("invalid_question_generation_audit_finish");
  }
}

function parseFinish(value: unknown): QuestionGenerationAuditFinishResult {
  if (!record(value) || (value.status !== "completed" && value.status !== "replayed") || !uuidV7(value.generationId) || !uuidV7(value.jobId)
    || !uuidV7(value.workspaceId) || !uuidV7(value.learnerId) || !Number.isSafeInteger(value.attempt)) {
    throw new Error("invalid_question_generation_audit_finish_result");
  }
  return { status: value.status, generationId: value.generationId, jobId: value.jobId, workspaceId: value.workspaceId, learnerId: value.learnerId, attempt: value.attempt as number };
}

function text(value: string, max: number) { return value.trim().length > 0 && value.length <= max; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
