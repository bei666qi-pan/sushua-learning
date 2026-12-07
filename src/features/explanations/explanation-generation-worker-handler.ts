import {registerGenerationInputs,prepareGenerationOutput} from '@/features/energy/server';
import {resultText} from '@/features/energy/usage-v2';
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";

import type { ExplanationGenerationAuditFinish, ExplanationGenerationAuditStart } from "@/features/ai/explanation-generation-audit-module";
import { JobExecutionError, type JobHandler } from "@/features/jobs/bullmq-job-worker";
import type { ExplanationGenerationWorkerInput } from "./explanation-generation-worker-input";

type Audit = { start(input: ExplanationGenerationAuditStart): Promise<{ generationId: string }>; finish(input: ExplanationGenerationAuditFinish): Promise<unknown> };
type Pipeline = { generateFromSources(input: { questionVersionId: string; mode: ExplanationGenerationWorkerInput["mode"]; question: ExplanationGenerationWorkerInput["question"]; sources: ExplanationGenerationWorkerInput["sources"] }): Promise<{ status: "succeeded" | "insufficient_grounding" | "failed_validation"; explanation?: unknown; provider?: string; model?: string; requestId?: string }> };

export function createExplanationGenerationWorkerHandler(input: { input: { load(jobId: string): Promise<ExplanationGenerationWorkerInput> }; audit: Audit; pipeline: Pipeline; publisher: { publish(input: { jobId: string; expectedAttempt: number; generationId: string; explanation: unknown }): Promise<{ explanationId: string }> }; model: { provider: string; model: string; promptVersion: string }; newId?: () => string; now?: () => Date }): JobHandler {
  const newId = input.newId ?? uuidv7; const now = input.now ?? (() => new Date());
  return async ({ job, signal, reportProgress }) => {
    const startedAt = now().getTime();
    if (job.type !== "explanation.generate" || !job.learnerId) throw new JobExecutionError("explanation_generation_target_mismatch", { retryable: false });
    const authoritative = await input.input.load(job.id);
    if (authoritative.jobId !== job.id || authoritative.workspaceId !== job.workspaceId || authoritative.learnerId !== job.learnerId || authoritative.questionVersionId !== job.resourceId) throw new JobExecutionError("explanation_generation_target_mismatch", { retryable: false });
    registerGenerationInputs([{id:authoritative.questionVersionId,text:resultText(authoritative.question)}]);await prepareGenerationOutput(16000);
    const generationId = checkpointId(job.checkpoint) ?? newId();
    const audit = await input.audit.start({ jobId: job.id, expectedAttempt: job.attempt, generationId, provider: input.model.provider, model: input.model.model, promptVersion: input.model.promptVersion, inputHash: hash(authoritative), settings: { strictGrounding: true, mode: authoritative.mode, maxSourceCharacters: authoritative.maxSourceCharacters } });
    if (audit.generationId !== generationId) throw new JobExecutionError("explanation_generation_audit_mismatch", { retryable: false });
    await reportProgress({ phase: "explanation_generation", percent: 10, messageCode: "explanation_generation_input_loaded" }, { generationId });
    const finish = async (status: "succeeded" | "failed" | "cancelled", schemaValid: boolean, grounded: boolean, errorCode: string | null, providerRequestId: string | null) => input.audit.finish({ jobId: job.id, expectedAttempt: job.attempt, generationId, usageId: newId(), status, schemaValid, grounded, inputTokens: 0, cachedTokens: 0, outputTokens: 0, cost: "0", currency: "CNY", latencyMs: Math.max(0, now().getTime() - startedAt), providerRequestId, errorCode, unitRates: {} });
    const fail = async (code: string, retryable: boolean) => { await finish("failed", false, false, code, null); throw new JobExecutionError(code, { retryable }); };
    if (!authoritative.sources.length) return fail("insufficient_grounding", false);
    if (signal.aborted) return fail("explanation_generation_cancelled", false);
    let result: Awaited<ReturnType<Pipeline["generateFromSources"]>>;
    try { result = await input.pipeline.generateFromSources({ questionVersionId: authoritative.questionVersionId, mode: authoritative.mode, question: authoritative.question, sources: authoritative.sources }); } catch { return fail("explanation_generation_provider_failed", true); }
    if (result.provider !== undefined && result.provider !== input.model.provider || result.model !== undefined && result.model !== input.model.model) return fail("explanation_generation_model_mismatch", false);
    if (result.status !== "succeeded" || result.explanation === undefined) return fail(result.status === "insufficient_grounding" ? "insufficient_grounding" : "explanation_generation_validation_failed", false);
    const published = await input.publisher.publish({ jobId: job.id, expectedAttempt: job.attempt, generationId, explanation: result.explanation });
    await finish("succeeded", true, true, null, result.requestId ?? null);
    const checkpoint = { generationId, explanationId: published.explanationId, questionVersionId: authoritative.questionVersionId, mode: authoritative.mode };
    await reportProgress({ phase: "explanation_generation", percent: 100, messageCode: "explanation_generation_published" }, checkpoint);
    return { checkpoint };
  };
}

function checkpointId(value: Record<string, unknown> | undefined) { if (value?.generationId === undefined) return undefined; if (typeof value.generationId !== "string" || !uuid(value.generationId)) throw new JobExecutionError("invalid_explanation_generation_checkpoint", { retryable: false }); return value.generationId; }
function hash(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function uuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
