import type { ModelProvider } from "@/features/ai/model-provider";
import type { GroundingSource } from "@/features/questions/grounding-source-module";
import { GROUNDED_EXPLANATION_JSON_SCHEMA, validateGroundedExplanation } from "./grounded-explanation-validator";
import { quoteAppearsInSource } from "@/features/questions/source-quote-match";

const MODES = new Set(["hint", "concise", "step_by_step", "distractors", "simpler", "example", "mnemonic"]);

type ExplanationMode = "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic";

export type GroundedExplanationRequest = {
  questionVersionId: string;
  mode: ExplanationMode;
  question: { stem: string; options: unknown; answer: unknown };
  sources: GroundingSource[];
};

export type GroundedExplanationResult =
  | { status: "succeeded"; explanation: unknown; provider: string; model: string; requestId?: string }
  | { status: "insufficient_grounding" }
  | { status: "failed_validation"; errorCode: string; provider?: string; model?: string; requestId?: string };

/** Sends only explicitly authorized sources through the model seam. */
export function createGroundedExplanationPipeline(input: { model: ModelProvider }) {
  return {
    async generateFromSources(request: GroundedExplanationRequest): Promise<GroundedExplanationResult> {
      validateRequest(request);
      if (!request.sources.length) return { status: "insufficient_grounding" };

      const result = await input.model.generateObject<unknown>({
        schemaVersion: 1,
        taskType: "explanation.generate",
        responseSchema: GROUNDED_EXPLANATION_JSON_SCHEMA,
        input: {
          question_version_id: request.questionVersionId,
          mode: request.mode,
          strict_grounding: true,
          question: structuredClone(request.question),
          sources: request.sources.map(copySource),
        },
      });
      const identity = { provider: result.provider, model: result.model, ...(result.requestId ? { requestId: result.requestId } : {}) };
      const validation = validateGroundedExplanation(result.object);
      if (!validation.ok) return { status: "failed_validation", errorCode: validation.issues[0]?.code ?? "invalid_explanation", ...identity };
      if (!sourcesAreRetrieved(result.object, request.sources)) return { status: "failed_validation", errorCode: "source_outside_retrieval", ...identity };
      return { status: "succeeded", explanation: result.object, ...identity };
    },
  };
}

function validateRequest(request: GroundedExplanationRequest) {
  if (!uuid(request.questionVersionId)) throw new Error("invalid_explanation_question_version");
  if (!MODES.has(request.mode)) throw new Error("invalid_explanation_mode");
  if (!record(request.question) || typeof request.question.stem !== "string" || !request.question.stem.trim() || request.question.stem.length > 20_000) {
    throw new Error("invalid_explanation_question");
  }
  if (!Array.isArray(request.sources) || request.sources.length > 20) throw new Error("invalid_explanation_sources");
}

function sourcesAreRetrieved(explanation: unknown, retrieved: GroundingSource[]) {
  if (!record(explanation) || !Array.isArray(explanation.sources)) return false;
  return explanation.sources.every((source) => {
    if (!record(source) || typeof source.document_version_id !== "string" || typeof source.page_id !== "string" || typeof source.block_id !== "string" || typeof source.source_hash !== "string" || typeof source.source_quote !== "string") return false;
    const allowed = retrieved.find((candidate) => candidate.documentVersionId === source.document_version_id
      && candidate.pageId === source.page_id && candidate.blockId === source.block_id && candidate.sourceHash === source.source_hash);
    return !!allowed && quoteAppearsInSource(allowed.sourceQuote, source.source_quote) && boxWithin(source.bbox, allowed.bbox);
  });
}

function copySource(source: GroundingSource) {
  return { documentVersionId: source.documentVersionId, pageId: source.pageId, blockId: source.blockId, bbox: [...source.bbox], sourceQuote: source.sourceQuote, sourceHash: source.sourceHash };
}

function boxWithin(value: unknown, container: [number, number, number, number]) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return false;
  const [x, y, width, height] = value as [number, number, number, number];
  const [left, top, availableWidth, availableHeight] = container;
  return x >= left && y >= top && width > 0 && height > 0 && x + width <= left + availableWidth && y + height <= top + availableHeight;
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuid(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
