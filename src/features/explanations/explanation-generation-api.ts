import {capacityResponse} from '../capacity/server';
import { v7 as uuidv7 } from "uuid";

type Mode = "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic";
type Identity = { learnerId: string; kind: "guest"; setCookie: string } | { learnerId: string; kind: "user" };
type Job = { id: string; resourceId: string };
type HandlerInput = {
  enabled: boolean;
  identity?: { resolve(request: Request): Promise<Identity> };
  questions?: { resolveQuestionVersionWorkspace(actor: { learnerId: string }, input: { questionVersionId: string }): Promise<string> };
  requests?: { schedule(actor: { learnerId: string; workspaceId: string }, input: { questionVersionId: string; mode: Mode; maxSourceCharacters: number; idempotencyKey: string; budget: { maxCostFen?: number; maxTokens?: number } }): Promise<{ status: "created" | "replayed"; job: Job }> };
  dispatcher?: { dispatch(job: Job): Promise<unknown> };
};
const MODES = new Set<Mode>(["hint", "concise", "step_by_step", "distractors", "simpler", "example", "mnemonic"]);

export function createExplanationGenerationHandler(input: HandlerInput) {
  return async (request: Request, questionVersionId: string): Promise<Response> => {
    if (!input.enabled) return failure(404, "not_found", false);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length > 200 || !uuid(questionVersionId)) return failure(400, "invalid_request", false);
    const parsed = await parse(request); if (!parsed) return failure(400, "invalid_body", false);
    if (!input.identity || !input.questions || !input.requests || !input.dispatcher) throw new Error("explanation_generation_dependencies_unavailable");
    const identity = await input.identity.resolve(request);
    try {
      const workspaceId = await input.questions.resolveQuestionVersionWorkspace({ learnerId: identity.learnerId }, { questionVersionId });
      const result = await input.requests.schedule({ learnerId: identity.learnerId, workspaceId }, { questionVersionId, idempotencyKey, ...parsed });
      await input.dispatcher.dispatch(result.job);
      const response = Response.json({ data: { job_id: result.job.id, resource_id: result.job.resourceId, state: "queued" }, meta: { request_id: uuidv7(), schema_version: "sushua.api.v1", idempotent_replay: result.status === "replayed" } }, { status: 202 });
      if (identity.kind === "guest") response.headers.set("set-cookie", identity.setCookie); return response;
    } catch(error) {
      const overload=capacityResponse(error);if(overload)return overload;
      const consentRequired=error instanceof Error&&error.message==='ai_consent_required';
      const response=consentRequired
        ? Response.json({error:{code:'ai_consent_required',message:'请先完成全站 AI 使用授权',retryable:false},request_id:uuidv7()},{status:400})
        : failure(503,'explanation_generation_failed',true);
      if(identity.kind==='guest')response.headers.set('set-cookie',identity.setCookie);
      return response;
    }
  };
}
async function parse(request: Request): Promise<{ mode: Mode; maxSourceCharacters: number; budget: { maxCostFen?: number; maxTokens?: number } } | undefined> { let body: unknown; try { body = await request.json(); } catch { return undefined; } if (!record(body) || Object.keys(body).some((key) => !["mode", "max_source_characters", "budget"].includes(key)) || !MODES.has(body.mode as Mode) || !integer(body.max_source_characters, 1, 20_000) || !record(body.budget)) return undefined; const maxTokens = body.budget.max_tokens, maxCostFen = body.budget.max_cost_fen; if (Object.keys(body.budget).some((key) => key !== "max_tokens" && key !== "max_cost_fen") || (maxTokens !== undefined && !integer(maxTokens, 0, Number.MAX_SAFE_INTEGER)) || (maxCostFen !== undefined && (typeof maxCostFen !== "number" || !Number.isFinite(maxCostFen) || maxCostFen < 0))) return undefined; return { mode: body.mode as Mode, maxSourceCharacters: body.max_source_characters, budget: { ...(maxTokens === undefined ? {} : { maxTokens }), ...(maxCostFen === undefined ? {} : { maxCostFen }) } }; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); } function integer(value: unknown, minimum: number, maximum: number): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum; } function uuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); } function failure(status: number, code: string, retryable: boolean) { return Response.json({ error: { code, message: "讲解任务暂时不可用", retryable }, request_id: uuidv7() }, { status }); }
