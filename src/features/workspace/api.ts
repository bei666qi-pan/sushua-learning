import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import type { CurrentIdentity } from "@/features/auth/current-identity";
import { createWorkspaceModule, type WorkspaceVisibility } from "./module";

type WorkspaceModule = ReturnType<typeof createWorkspaceModule>;
type IdentityResolver = { resolve(request: Request): Promise<CurrentIdentity> };

export function createWorkspaceCollectionHandlers(input: {
  enabled: boolean;
  identity?: IdentityResolver;
  workspaces?: WorkspaceModule;
}) {
  return {
    GET: (request: Request) => handleList(input, request),
    POST: (request: Request) => handleCreate(input, request),
  };
}

async function handleList(input: HandlerDependencies, request: Request): Promise<Response> {
  if (!input.enabled) return notFound();
  const { identity, workspaces } = requireDependencies(input);
  const current = await identity.resolve(request);
  const items = await workspaces.listVisibleWorkspaces(identityContext(current));
  return withIdentityCookie(Response.json({
    data: { items },
    meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", learner_id: current.learnerId, identity_kind: current.kind, next_cursor: null },
  }), current);
}

async function handleCreate(input: HandlerDependencies, request: Request): Promise<Response> {
  if (!input.enabled) return notFound();
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return apiError(400, "idempotency_key_required", "需要有效的 Idempotency-Key", false);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "invalid_json", "请求格式错误", false);
  }
  const parsed = parseCreateBody(body);
  if ("error" in parsed) return apiError(400, parsed.error, parsed.message, false);

  const { identity, workspaces } = requireDependencies(input);
  const current = await identity.resolve(request);
  const expected = request.headers.get("x-expected-learner-id");
  if (expected !== null && expected !== current.learnerId) return apiError(409, "learner_changed", "学习身份已变化，请回到原账号继续操作。", false);
  const id = uuidv7();
  const requestHash = createHash("sha256").update(JSON.stringify(parsed.value)).digest("hex");
  let result: Awaited<ReturnType<WorkspaceModule["createWorkspace"]>>;
  try {
    result = await workspaces.createWorkspace(identityContext(current), {
      id,
      slug: createSlug(parsed.value.title, id),
      ...parsed.value,
      idempotencyKey,
      requestHash,
    });
  } catch (error) {
    // 未捕获的建库异常只会返回无正文的 500，前端只能显示通用兜底文案；这里降级成可读错误。
    console.error("workspace_create_failed", error);
    return withIdentityCookie(apiError(503, "workspace_create_failed", "学习内容暂时无法创建，请稍后重试", true), current);
  }
  if (result.status === "conflict") {
    return withIdentityCookie(apiError(409, "idempotency_conflict", "该幂等键已用于不同请求", false), current);
  }

  return withIdentityCookie(Response.json({
    data: result.workspace,
    meta: {
      request_id: uuidv7(),
      schema_version: "sushua.api.v1",
      idempotent_replay: result.status === "replayed",
    },
  }, { status: result.status === "created" ? 201 : 200 }), current);
}

type HandlerDependencies = Parameters<typeof createWorkspaceCollectionHandlers>[0];

function requireDependencies(input: HandlerDependencies) {
  if (!input.identity || !input.workspaces) throw new Error("workspace_api_dependencies_unavailable");
  return { identity: input.identity, workspaces: input.workspaces };
}

function parseCreateBody(body: unknown):
  | { value: { title: string; visibility: WorkspaceVisibility } }
  | { error: string; message: string } {
  if (!body || typeof body !== "object") return { error: "invalid_body", message: "请求正文无效" };
  const candidate = body as Record<string, unknown>;
  const title = typeof candidate.title === "string" ? candidate.title.trim() : "";
  if (!title || title.length > 80) return { error: "invalid_title", message: "学习内容名称须为 1–80 个字符" };
  const visibility = candidate.visibility ?? "private";
  if (visibility !== "private" && visibility !== "link" && visibility !== "public") {
    return { error: "invalid_visibility", message: "可见性无效" };
  }
  return { value: { title, visibility } };
}

function identityContext(identity: CurrentIdentity) {
  return { learnerId: identity.learnerId, ...(identity.kind === "user" ? { userId: identity.userId } : {}) };
}

/**
 * `workspaces_slug_format` 约束要求 `^[a-z0-9][a-z0-9-]{2,62}$`，即 slug 总长不超过 63。
 * 标题里能提取出的 ASCII 词干长短不一，而后面还要拼上「-」和一个 36 字符的 uuid，
 * 所以词干必须先按剩余预算截断，否则长英文标题会撞上约束、让建库直接 500。
 */
const SLUG_MAX_LENGTH = 63;
const SLUG_STEM_FALLBACK = "workspace";

function createSlug(title: string, id: string) {
  const stem = title.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const budget = SLUG_MAX_LENGTH - id.length - 1;
  const truncated = budget > 0 ? stem.slice(0, budget).replace(/-+$/g, "") : "";
  return `${truncated || SLUG_STEM_FALLBACK}-${id}`;
}

function withIdentityCookie(response: Response, identity: CurrentIdentity) {
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("vary", "Cookie");
  if (identity.kind === "guest") response.headers.append("set-cookie", identity.setCookie);
  return response;
}

function notFound() {
  return apiError(404, "not_found", "Not found", false);
}

function apiError(status: number, code: string, message: string, retryable: boolean) {
  return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status });
}
