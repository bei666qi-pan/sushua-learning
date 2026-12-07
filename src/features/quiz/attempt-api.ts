import { v7 as uuidv7 } from "uuid";
import type { CurrentIdentity } from "@/features/auth/current-identity";
import type { createAttemptCompletionModule } from "./attempt-completion-module";
import type { createAttemptWriteModule } from "./attempt-write-module";
import type { createAttemptReadModule } from './attempt-read-module';
import type { createResponseWriteModule, ResponseInput } from "./response-write-module";

type IdentityResolver = { resolve(request: Request): Promise<CurrentIdentity> };
type AttemptWriter = ReturnType<typeof createAttemptWriteModule>;
type ResponseWriter = ReturnType<typeof createResponseWriteModule>;
type Completion = ReturnType<typeof createAttemptCompletionModule>;

export function createAttemptHandlers(input: {
  enabled: boolean;
  identity?: IdentityResolver;
  attempts?: AttemptWriter;
  responses?: ResponseWriter;
  completion?: Completion;
  reader?: ReturnType<typeof createAttemptReadModule>;
  newId?: () => string;
}) {
  const newId = input.newId ?? uuidv7;
  return {
    async read(request: Request, attemptId: string): Promise<Response> {
      if (!input.enabled) return apiError(404, 'not_found', 'Not found', false);
      const query = new URL(request.url).searchParams;
      const workspaceId = query.get('workspace_id');
      const limit = query.get('limit');
      const cursor = query.get('cursor');
      if (!uuidV7(attemptId) || !uuidV7(workspaceId)
        || [...query.keys()].some((key) => !['workspace_id', 'limit', 'cursor'].includes(key) || query.getAll(key).length !== 1)
        || (limit !== null && (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > 100))
        || (cursor !== null && (!cursor || cursor.length > 1024))) return apiError(400, 'invalid_attempt_query', '练习查询参数无效', false);
      let identity: CurrentIdentity | undefined;
      try {
        if (!input.identity || !input.reader) throw new Error('attempt_reader_unavailable');
        identity = await input.identity.resolve(request);
        if (identityChanged(request, identity)) return apiError(409, 'learner_changed', '学习身份已变化，请切回原账号。', false);
        const result = await input.reader.get({ learnerId: identity.learnerId, workspaceId }, {
          attemptId, ...(limit ? { limit: Number(limit) } : {}), ...(cursor ? { cursor } : {}),
        });
        if (!result) return withCookie(apiError(404, 'attempt_not_found', '练习不存在或无权访问', false), identity);
        const a = result.attempt;
        return withCookie(Response.json({ data: {
          attempt: { id: a.id, workspace_id: a.workspaceId, mode: a.mode, status: a.status, started_at: a.startedAt, completed_at: a.completedAt },
          responses: result.responses.map((r) => ({ id: r.id, question_version_id: r.questionVersionId, sequence: r.sequence,
            response: r.response, normalized_response: r.normalizedResponse, correctness: r.correctness,
            score: r.score, max_score: r.maxScore, duration_ms: r.durationMs, hints_used: r.hintsUsed, answered_at: r.answeredAt, grading_method:r.gradingMethod })),
        }, meta: { request_id: uuidv7(), schema_version: 'sushua.api.v1', learner_id: identity.learnerId, ...(result.nextCursor ? { next_cursor: result.nextCursor } : {}) } }), identity);
      } catch (caught) {
        const code = caught instanceof Error ? caught.message : '';
        const failure = ['invalid_attempt_cursor', 'invalid_attempt_limit', 'invalid_attempt_id'].includes(code)
          ? apiError(400, code, '练习查询参数无效', false) : apiError(503, 'attempt_read_failed', '练习记录暂时不可用', true);
        return identity ? withCookie(failure, identity) : failure;
      }
    },
    async create(request: Request): Promise<Response> {
      if (!input.enabled) return apiError(404, "not_found", "Not found", false);
      if (!hasIdempotencyKey(request)) return apiError(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
      const body = await readJson(request);
      if ("error" in body) return body.error;
      const parsed = parseCreate(body.value);
      if ("error" in parsed) return apiError(400, parsed.error, "创建练习参数无效", false);
      const dependencies = requireDependencies(input);
      const identity = await dependencies.identity.resolve(request);
      if (identityChanged(request, identity)) return apiError(409, 'learner_changed', '学习身份已变化，请切回原账号。', false);
      try {
        const result = await dependencies.attempts.create(actor(identity, parsed.value.workspaceId), {
          id: newId(),
          mode: parsed.value.mode,
          clientKey: parsed.value.clientKey,
        });
        return withCookie(Response.json({
          data: attemptPayload(result.attempt),
          meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" },
        }, { status: result.status === "created" ? 201 : 200 }), identity);
      } catch (caught) {
        return withCookie(writeError(caught), identity);
      }
    },

    async submitResponses(request: Request, attemptId: string): Promise<Response> {
      if (!input.enabled) return apiError(404, "not_found", "Not found", false);
      if (!uuidV7(attemptId)) return apiError(400, "invalid_attempt_id", "练习 ID 无效", false);
      if (!hasIdempotencyKey(request)) return apiError(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
      const body = await readJson(request);
      if ("error" in body) return body.error;
      const parsed = parseResponses(body.value);
      if ("error" in parsed) return apiError(400, parsed.error, "作答参数无效", false);
      const dependencies = requireDependencies(input);
      const identity = await dependencies.identity.resolve(request);
      if (identityChanged(request, identity)) return apiError(409, 'learner_changed', '学习身份已变化，请切回原账号。', false);
      try {
        const result = await dependencies.responses.submitBatch(actor(identity, parsed.value.workspaceId), {
          attemptId,
          responses: parsed.value.responses,
        });
        return withCookie(Response.json({
          data: { responses: result.responses },
          meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" },
        }, { status: result.status === "created" ? 201 : 200 }), identity);
      } catch (caught) {
        return withCookie(writeError(caught), identity);
      }
    },

    async complete(request: Request, attemptId: string): Promise<Response> {
      if (!input.enabled) return apiError(404, "not_found", "Not found", false);
      if (!uuidV7(attemptId)) return apiError(400, "invalid_attempt_id", "练习 ID 无效", false);
      if (!hasIdempotencyKey(request)) return apiError(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
      const body = await readJson(request);
      if ("error" in body) return body.error;
      const parsed = parseCompletion(body.value);
      if ("error" in parsed) return apiError(400, parsed.error, "交卷参数无效", false);
      const dependencies = requireDependencies(input);
      const identity = await dependencies.identity.resolve(request);
      if (identityChanged(request, identity)) return apiError(409, 'learner_changed', '学习身份已变化，请切回原账号。', false);
      try {
        const result = await dependencies.completion.complete(actor(identity, parsed.value.workspaceId), { attemptId });
        return withCookie(Response.json({
          data: { id: result.attemptId, status: result.status === "completed" ? "completed" : "completed", mastery_updates: result.masteryUpdates },
          meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" },
        }), identity);
      } catch (caught) {
        return withCookie(writeError(caught), identity);
      }
    },
  };
}

type Dependencies = Parameters<typeof createAttemptHandlers>[0];

function identityChanged(request: Request, identity: CurrentIdentity) {
  const expected = request.headers.get('x-expected-learner-id');
  return !!expected && expected !== identity.learnerId;
}

function requireDependencies(input: Dependencies): Required<Pick<Dependencies, "identity" | "attempts" | "responses" | "completion">> {
  if (!input.identity || !input.attempts || !input.responses || !input.completion) throw new Error("attempt_api_dependencies_unavailable");
  return { identity: input.identity, attempts: input.attempts, responses: input.responses, completion: input.completion };
}

function actor(identity: CurrentIdentity, workspaceId: string) {
  return { learnerId: identity.learnerId, workspaceId };
}

async function readJson(request: Request): Promise<{ value: unknown } | { error: Response }> {
  try { return { value: await request.json() }; } catch { return { error: apiError(400, "invalid_json", "请求格式错误", false) }; }
}

function parseCreate(value: unknown): { value: { workspaceId: string; mode: "practice" | "exam" | "review"; clientKey: string } } | { error: string } {
  if (!record(value) || hasUnknown(value, ["workspace_id", "mode", "client_key"])) return { error: "invalid_body" };
  if (!uuidV7(value.workspace_id) || !["practice", "exam", "review"].includes(String(value.mode))
    || typeof value.client_key !== "string" || !value.client_key || value.client_key.length > 200 || value.client_key.trim() !== value.client_key) return { error: "invalid_body" };
  return { value: { workspaceId: value.workspace_id, mode: value.mode as "practice" | "exam" | "review", clientKey: value.client_key } };
}

function parseResponses(value: unknown): { value: { workspaceId: string; responses: ResponseInput[] } } | { error: string } {
  if (!record(value) || hasUnknown(value, ["workspace_id", "responses"]) || !uuidV7(value.workspace_id)
    || !Array.isArray(value.responses) || value.responses.length < 1 || value.responses.length > 100) return { error: "invalid_body" };
  const responses = value.responses.map((item) => {
    if (!record(item) || hasUnknown(item, ["id", "question_version_id", "sequence", "response", "duration_ms", "hints_used", "self_evaluation", "feedback_id"])
      || !uuidV7(item.id) || !uuidV7(item.question_version_id) || typeof item.sequence !== "number" || !Number.isSafeInteger(item.sequence) || item.sequence < 1
      || !Array.isArray(item.response) || !item.response.every((answer) => typeof answer === "string")
      || typeof item.duration_ms !== "number" || !Number.isSafeInteger(item.duration_ms) || item.duration_ms < 0
      || (item.feedback_id!==undefined&&!uuidV7(item.feedback_id))
      || (item.self_evaluation !== undefined && typeof item.self_evaluation !== 'boolean')
      || (item.hints_used !== undefined && (typeof item.hints_used !== "number" || !Number.isSafeInteger(item.hints_used) || item.hints_used < 0 || item.hints_used > 2147483647))) return undefined;
    return { id: item.id, questionVersionId: item.question_version_id, sequence: item.sequence, response: item.response, durationMs: item.duration_ms, hintsUsed: item.hints_used ?? 0, ...(typeof item.self_evaluation==='boolean'?{selfEvaluation:item.self_evaluation}:{}),...(typeof item.feedback_id==='string'?{feedbackId:item.feedback_id}:{}) };
  });
  if (responses.some((item) => !item)) return { error: "invalid_body" };
  return { value: { workspaceId: value.workspace_id, responses: responses as ResponseInput[] } };
}

function parseCompletion(value: unknown): { value: { workspaceId: string } } | { error: string } {
  if (!record(value) || hasUnknown(value, ["workspace_id"]) || !uuidV7(value.workspace_id)) return { error: "invalid_body" };
  return { value: { workspaceId: value.workspace_id } };
}

function attemptPayload(attempt: Record<string, unknown>) {
  return {
    id: attempt.id,
    workspace_id: attempt.workspaceId,
    learner_id: attempt.learnerId,
    mode: attempt.mode,
    status: attempt.status,
    client_key: attempt.clientKey,
  };
}

function hasIdempotencyKey(request: Request) {
  const key = request.headers.get("idempotency-key")?.trim();
  return Boolean(key && key.length <= 200);
}

function hasUnknown(value: Record<string, unknown>, allowed: string[]) { return Object.keys(value).some((key) => !allowed.includes(key)); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function withCookie(response: Response, identity: CurrentIdentity) { if (identity.kind === "guest") response.headers.append("set-cookie", identity.setCookie); return response; }
function apiError(status: number, code: string, message: string, retryable: boolean) { return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status }); }

function writeError(caught: unknown) {
  const code = caught instanceof Error ? caught.message : "attempt_write_failed";
  if (code === "mastery_time_conflict") return apiError(409, code, "交卷时间早于最近学习记录，作答已保留，请稍后重试", true);
  if (code === "attempt_has_no_responses") return apiError(409, code, "尚未保存作答，请完成作答后再交卷", false);
  if (["attempt_not_found", "question_version_not_found"].includes(code)) return apiError(404, code, "练习或题目不可用", false);
  if (["attempt_not_active", "attempt_not_completable", "attempt_idempotency_conflict", "response_idempotency_conflict"].includes(code)) return apiError(409, code, "练习状态或幂等请求冲突", false);
  if (["attempt_workspace_forbidden"].includes(code) || isPermission(caught)) return apiError(403, "attempt_permission_required", "没有该练习的操作权限", false);
  if (code.startsWith("invalid_") || code === "unsupported_response_grading" || code === "attempt_has_no_mastery_evidence") return apiError(400, code, "练习参数无效", false);
  return apiError(503, "attempt_write_failed", "练习记录暂时不可用", true);
}

function isPermission(error: unknown) { return Boolean(error && typeof error === "object" && "code" in error && error.code === "42501"); }
