import {parseReviewScope,reviewScopeKeys,type ReviewScope} from '../courses/review-scope';
import { v7 as uuidv7 } from "uuid";
import type { CurrentIdentity } from "@/features/auth/current-identity";
import type { createWrongQuestionReadModule, WrongQuestion } from "./wrong-question-read-module";

type Identity = { resolve(request: Request): Promise<CurrentIdentity> };
type Reader = ReturnType<typeof createWrongQuestionReadModule>;

export function createWrongQuestionHandlers(input: { enabled: boolean; identity?: Identity; reader?: Reader }) {
  return {
    async LIST(request: Request): Promise<Response> {
      if (!input.enabled) return error(404, "not_found", "Not found", false);
      const parsed = parseQuery(request.url);
      if ("error" in parsed) return error(400, parsed.error, "错题查询参数无效", false);
      if (!input.identity || !input.reader) throw new Error("wrong_question_api_dependencies_unavailable");
      const identity = await input.identity.resolve(request);
      try {
        const expected=request.headers.get('x-sushua-learner-id');
        if(expected&&expected!==identity.learnerId)return withCookie(error(409,'learner_identity_changed','学习身份已变化',false),identity);
        const result = await input.reader.list({ learnerId: identity.learnerId }, parsed.value);
        return withCookie(Response.json({
          data: { items: result.items.map(item) },
          meta: { request_id: uuidv7(), schema_version: "sushua.api.v1",learner_id:identity.learnerId, ...(parsed.value.scope?{review_scope:result.scope,workspace_ids:result.workspaceIds}:{}),...(result.nextCursor ? { next_cursor: result.nextCursor } : {}) },
        }), identity);
      } catch (caught) {
        const code = caught instanceof Error ? caught.message : "wrong_question_read_failed";
        if (["invalid_workspace_id", "invalid_concept_id", "invalid_wrong_question_limit", "invalid_wrong_question_cursor"].includes(code)) {
          return withCookie(error(400, code, "错题查询参数无效", false), identity);
        }
        if(code==="review_scope_not_found")return withCookie(error(404,"not_found","内容不存在或已移出课程",false),identity);
        return withCookie(error(503, "wrong_question_read_failed", "错题记录暂时不可用", true), identity);
      }
    },
  };
}

function parseQuery(raw: string): { value: { scope?:ReviewScope;workspaceId: string; conceptId?: string; cursor?: string; limit?: number } } | { error: string } {
  const query = new URL(raw).searchParams;
  if (![...query.keys()].every((key) => ([...reviewScopeKeys,"workspace_id", "concept_id", "cursor", "limit"] as readonly string[]).includes(key))
    || ["workspace_id", "concept_id", "cursor", "limit"].some((key) => query.getAll(key).length > 1)) return { error: "invalid_query" };
  let scope;try{scope=parseReviewScope(query);}catch{return {error:"invalid_review_scope"};}
  const workspaceId = query.get("workspace_id");
  const conceptId = query.get("concept_id");
  const cursor = query.get("cursor");
  const limit = query.get("limit");
  if (scope&&scope.courseId!==workspaceId)return {error:"invalid_review_scope"};
  if (!uuidV7(workspaceId)) return { error: "invalid_workspace_id" };
  if (conceptId !== null && !uuidV7(conceptId)) return { error: "invalid_concept_id" };
  if (cursor !== null && (!cursor || cursor.length > 1024)) return { error: "invalid_wrong_question_cursor" };
  if (limit !== null && (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > 100)) return { error: "invalid_wrong_question_limit" };
  return { value: { workspaceId,...(scope?{scope}:{}), ...(conceptId ? { conceptId } : {}), ...(cursor ? { cursor } : {}), ...(limit ? { limit: Number(limit) } : {}) } };
}

function item(value: WrongQuestion) {
  return {
    question_id: value.questionId,
    question_version_id: value.questionVersionId,
    workspace_id: value.workspaceId,
    stem: value.stem,
    type: value.type,
    ...(value.chapter ? { chapter: value.chapter } : {}),
    wrong_count: value.wrongCount,
    last_wrong_at: value.lastWrongAt,
    last_answered_at: value.lastAnsweredAt,
    last_correctness: value.lastCorrectness,
    concepts: value.concepts,
    ...(value.latestError ? { latest_error: value.latestError } : {}),
  };
}

function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function withCookie(response: Response, identity: CurrentIdentity) { if (identity.kind === "guest") response.headers.append("set-cookie", identity.setCookie); return response; }
function error(status: number, code: string, message: string, retryable: boolean) { return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status }); }
