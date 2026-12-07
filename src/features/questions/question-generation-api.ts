import {capacityResponse} from '../capacity/server';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import { v7 as uuidv7 } from "uuid";
import type { JobEnvelope } from "@sushua/job-contracts";
import type { JobDispatcher } from "@/features/jobs/job-dispatcher";

type Identity = { learnerId: string; kind: "guest"; setCookie: string } | { learnerId: string; userId: string; kind: "user" };
type Requests = { schedule(actor: { learnerId: string; workspaceId: string }, input: { documentVersionId: string; maxSourceCharacters: number; requestedCount: number; difficulty?:GenerationDifficulty; idempotencyKey: string; budget: { maxCostFen?: number; maxTokens?: number } }): Promise<{ status: "created" | "replayed"; job: JobEnvelope }> };

export function createQuestionGenerationHandler(input: { enabled: boolean; identity?: { resolve(request: Request): Promise<Identity> }; requests?: Requests; dispatcher?: Pick<JobDispatcher, "dispatch"> }) {
  return async (request: Request, workspaceId: string): Promise<Response> => {
    if (!input.enabled) return error(404, "not_found", "Not found", false);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200) return error(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
    if (!uuid(workspaceId)) return error(400, "invalid_workspace_id", "Workspace id 无效", false);
    let body: unknown;
    try { body = await request.json(); } catch { return error(400, "invalid_json", "请求格式错误", false); }
    const parsed = parse(body, idempotencyKey);
    if ("error" in parsed) return error(400, parsed.error ?? "invalid_body", "请求参数无效", false);
    if (!input.identity || !input.requests || !input.dispatcher) throw new Error("question_generation_dependencies_unavailable");
    const current = await input.identity.resolve(request);
    const expectedLearner=request.headers.get('x-sushua-learner-id');
    if(expectedLearner&&expectedLearner!==current.learnerId){
      const response=error(409,'learner_identity_changed','学习身份已变化，请重新操作',false);
      if(current.kind==='guest')response.headers.set('set-cookie',current.setCookie);
      return response;
    }
    try {
      const result = await input.requests.schedule({ learnerId: current.learnerId, workspaceId }, parsed);
      await input.dispatcher.dispatch(result.job);
      const response = Response.json({ data: { job_id: result.job.id, resource_id: result.job.resourceId, state: "queued", status_url: `/api/v1/jobs/${result.job.id}`, stream_url: `/api/v1/jobs/${result.job.id}/stream` }, meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" } }, { status: 202 });
      if (current.kind === "guest") response.headers.set("set-cookie", current.setCookie);
      return response;
    } catch (caught) {
      const overload=capacityResponse(caught);if(overload)return overload;
      const code = caught instanceof Error ? caught.message : "question_generation_failed";
      if(code==='external_ai_consent_required'){
        const response=error(400,code,'请先完成全站 AI 使用授权',false);
        if(current.kind==='guest')response.headers.set('set-cookie',current.setCookie);
        return response;
      }
      // 解析中 → 可重试的 document_not_ready；解析已失败 → 不可重试的 document_parse_failed。
      // 若一律返回可重试的 503，客户端会在解析已失败时一直空转重试（实测最长 15 分钟）。
      if(code==='question_generation_document_not_found'){
        const response=error(503,'document_not_ready','资料尚未完成解析，请稍后重试。',true);
        if(current.kind==='guest')response.headers.set('set-cookie',current.setCookie);
        return response;
      }
      if(code==='question_generation_document_failed'){
        const response=error(409,'document_parse_failed','这份资料解析失败，无法出题。请先确认文件可解析后重新上传。',false);
        if(current.kind==='guest')response.headers.set('set-cookie',current.setCookie);
        return response;
      }
      const response = error(code === "question_generation_idempotency_conflict" ? 409 : 503, code === "question_generation_idempotency_conflict" ? "idempotency_conflict" : "question_generation_failed", "题目生成任务暂时不可用", code !== "question_generation_idempotency_conflict");
      if (current.kind === "guest") response.headers.set("set-cookie", current.setCookie);
      return response;
    }
  };
}

function parse(value: unknown, idempotencyKey: string) {
  if (!record(value) || Object.keys(value).some((key) => !["document_version_id", "max_source_characters", "requested_count", "difficulty", "budget", "ai_consent"].includes(key))) return { error: "invalid_body" };
  if (value.ai_consent!==undefined&&(!record(value.ai_consent) || typeof value.ai_consent.generation !== 'boolean' || typeof value.ai_consent.independent_validation !== 'boolean'
    || Object.keys(value.ai_consent).some(key => key !== 'generation' && key !== 'independent_validation'))) return {error:'invalid_body'};
  const documentVersionId = typeof value.document_version_id === "string" ? value.document_version_id : "";
  const maxSourceCharacters = value.max_source_characters;
  const requestedCount = value.requested_count;
  if(value.difficulty!==undefined&&!isGenerationDifficulty(value.difficulty))return {error:"invalid_difficulty"};
  const budget = value.budget;
  if (!uuid(documentVersionId) || !integerWithin(maxSourceCharacters, 1, 20_000) || !integerWithin(requestedCount, 1, 50) || !record(budget)) return { error: "invalid_body" };
  const maxTokens = budget.max_tokens, maxCostFen = budget.max_cost_fen;
  if (Object.keys(budget).some((key) => key !== "max_tokens" && key !== "max_cost_fen") || (maxTokens !== undefined && !integerWithin(maxTokens, 0, Number.MAX_SAFE_INTEGER)) || (maxCostFen !== undefined && (typeof maxCostFen !== "number" || !Number.isFinite(maxCostFen) || maxCostFen < 0))) return { error: "invalid_budget" };
  return { documentVersionId, maxSourceCharacters, requestedCount, ...(value.difficulty===undefined?{}:{difficulty:value.difficulty}), idempotencyKey, ...(value.ai_consent===undefined?{}:{aiConsent:{generation:true as const,independentValidation:true as const}}), budget: { ...(maxTokens === undefined ? {} : { maxTokens }), ...(maxCostFen === undefined ? {} : { maxCostFen }) } };
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function integerWithin(value: unknown, minimum: number, maximum: number): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum; }
function error(status: number, code: string, message: string, retryable: boolean) { return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status }); }
