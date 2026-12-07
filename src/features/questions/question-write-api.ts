import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import type { CurrentIdentity } from "@/features/auth/current-identity";
import type { createQuestionWriteModule, CreateConcurrentQuestionVersionInput } from "./question-write-module";

type QuestionModule = ReturnType<typeof createQuestionWriteModule>;
type IdentityResolver = { resolve(request: Request): Promise<CurrentIdentity> };

export function createQuestionWriteHandler(input: { enabled: boolean; identity?: IdentityResolver; questions?: QuestionModule }) {
  return async (request: Request, questionId: string): Promise<Response> => {
    if (!input.enabled) return error(404, "not_found", "Not found", false);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length > 200) return error(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
    const baseVersionId = request.headers.get("if-match")?.trim();
    if (!baseVersionId || !uuidV7(baseVersionId)) return error(400, "if_match_required", "需要有效的 If-Match 版本", false);
    if (!uuidV7(questionId)) return error(400, "invalid_question_id", "题目 ID 无效", false);
    let body: unknown;
    try { body = await request.json(); } catch { return error(400, "invalid_json", "请求格式错误", false); }
    const parsed = parse(body, questionId, baseVersionId, idempotencyKey);
    if ("error" in parsed) return error(400, parsed.error, "题目版本参数无效", false);
    if (!input.identity || !input.questions) throw new Error("question_write_dependencies_unavailable");
    const identity = await input.identity.resolve(request);
    try {
      const result = await input.questions.createNextVersionIfCurrent(
        { learnerId: identity.learnerId, workspaceId: parsed.workspaceId },
        { ...parsed.input, versionId: uuidv7() },
      );
      return withCookie(Response.json({
        data: { id: result.version.id, version: result.version.version, previous_version_id: result.version.previousVersionId },
        meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" },
      }, { status: result.status === "created" ? 201 : 200 }), identity);
    } catch (caught) {
      return withCookie(writeError(caught), identity);
    }
  };
}

type Parsed = { workspaceId: string; input: Omit<CreateConcurrentQuestionVersionInput, "versionId" | "questionId" | "baseVersionId" | "idempotencyKey" | "requestHash"> & Pick<CreateConcurrentQuestionVersionInput, "questionId" | "baseVersionId" | "idempotencyKey" | "requestHash"> };

function parse(body: unknown, questionId: string, baseVersionId: string, idempotencyKey: string): Parsed | { error: string } {
  if (!record(body)) return { error: "invalid_body" };
  const allowed = new Set(["workspace_id", "stem", "options", "answer", "rubric", "explanation", "difficulty", "cognitive_level", "chapter", "confidence", "sources"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) return { error: "invalid_body" };
  if (!uuidV7(body.workspace_id) || typeof body.stem !== "string" || !Array.isArray(body.options) || !Array.isArray(body.answer) || !record(body.rubric)
    || typeof body.difficulty !== "number" || typeof body.cognitive_level !== "string" || typeof body.confidence !== "number" || !Array.isArray(body.sources)
    || (body.explanation !== undefined && typeof body.explanation !== "string") || (body.chapter !== undefined && typeof body.chapter !== "string")) return { error: "invalid_body" };
  const sources = body.sources.map(source).filter((value): value is NonNullable<typeof value> => value !== undefined);
  if (sources.length !== body.sources.length) return { error: "invalid_question_sources" };
  const canonical = canonicalJson({ question_id: questionId, base_version_id: baseVersionId, body });
  return {
    workspaceId: body.workspace_id,
    input: {
      questionId,
      baseVersionId,
      idempotencyKey,
      requestHash: createHash("sha256").update(`${idempotencyKey}\n${canonical}`).digest("hex"),
      stem: body.stem,
      options: body.options,
      answer: body.answer,
      rubric: body.rubric,
      ...(body.explanation === undefined ? {} : { explanation: body.explanation }),
      difficulty: body.difficulty,
      cognitiveLevel: body.cognitive_level,
      ...(body.chapter === undefined ? {} : { chapter: body.chapter }),
      confidence: body.confidence,
      sources,
    },
  };
}

function source(value: unknown) {
  if (!record(value) || Object.keys(value).some((key) => !["document_version_id", "page_id", "block_id", "bbox", "source_quote", "source_hash", "relation", "source_representation"].includes(key))
    || !uuidV7(value.document_version_id) || !uuidV7(value.page_id) || !uuidV7(value.block_id) || !Array.isArray(value.bbox)
    || (value.source_representation!==undefined&&!(["text","markdown"] as unknown[]).includes(value.source_representation))
    || typeof value.source_quote !== "string" || typeof value.source_hash !== "string" || !["supports_stem", "supports_answer", "supports_explanation"].includes(String(value.relation))) return undefined;
  return {...(value.source_representation==="text"||value.source_representation==="markdown"?{sourceRepresentation:value.source_representation as "text"|"markdown"}:{}),documentVersionId: value.document_version_id, pageId: value.page_id, blockId: value.block_id, bbox: value.bbox as [number, number, number, number], sourceQuote: value.source_quote, sourceHash: value.source_hash, relation: value.relation as "supports_stem" | "supports_answer" | "supports_explanation" };
}

function writeError(caught: unknown) {
  const code = caught instanceof Error ? caught.message : "question_write_failed";
  if (code === "question_not_found") return error(404, code, "题目不可用", false);
  if (code === "question_version_conflict") return error(409, code, "题目已更新，请刷新后重试", false);
  if (code === "question_version_idempotency_conflict") return error(409, "idempotency_conflict", "该幂等键已用于不同请求", false);
  if (code.startsWith("invalid_question_") || code === "ai_question_source_coverage_required") return error(400, code, "题目版本参数无效", false);
  if (isPermission(caught)) return error(403, "editor_permission_required", "需要编辑权限", false);
  return error(503, "question_write_failed", "题目版本暂时不可用", true);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!record(value)) throw new Error("invalid_json_canonicalization");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function isPermission(error: unknown) { return !!error && typeof error === "object" && "code" in error && error.code === "42501"; }
function error(status: number, code: string, message: string, retryable: boolean) { return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status }); }
function withCookie(response: Response, identity: CurrentIdentity) { if (identity.kind === "guest") response.headers.append("set-cookie", identity.setCookie); return response; }
