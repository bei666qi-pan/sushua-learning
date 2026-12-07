import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import type { GroundingSource } from "@/features/questions/grounding-source-module";

type Mode = "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic";
export type ExplanationGenerationWorkerInput = {
  jobId: string;
  workspaceId: string;
  learnerId: string;
  questionVersionId: string;
  mode: Mode;
  maxSourceCharacters: number;
  question: { stem: string; options: unknown; answer: unknown };
  sources: GroundingSource[];
};

/** Worker-only read seam: SQL derives all tenant identity from the claimed Job. */
export function createExplanationGenerationWorkerInputModule(runtime: PostgresRuntime) {
  return {
    async load(jobId: string): Promise<ExplanationGenerationWorkerInput> {
      if (!uuid(jobId)) throw new Error("invalid_explanation_generation_job_id");
      return runtime.withTenant({ learnerId: uuidv7() }, async ({ query }) => {
        const result = await query<{ result: unknown }>("SELECT load_explanation_generation_input_v1($1) AS result", [jobId]);
        return parse(result.rows[0]?.result);
      });
    },
  };
}

function parse(value: unknown): ExplanationGenerationWorkerInput {
  if (!record(value) || !uuid(value.jobId) || !uuid(value.workspaceId) || !uuid(value.learnerId) || !uuid(value.questionVersionId)
    || !modes(value.mode) || !integer(value.maxSourceCharacters, 1, 20_000)
    || !record(value.question) || typeof value.question.stem !== "string" || !Array.isArray(value.sources)) throw new Error("invalid_explanation_generation_input");
  return {
    jobId: value.jobId,
    workspaceId: value.workspaceId,
    learnerId: value.learnerId,
    questionVersionId: value.questionVersionId,
    mode: value.mode,
    maxSourceCharacters: value.maxSourceCharacters,
    question: { stem: value.question.stem, options: value.question.options, answer: value.question.answer },
    sources: value.sources.map(source),
  };
}

function source(value: unknown): GroundingSource {
  if (!record(value) || !uuid(value.documentVersionId) || !uuid(value.pageId) || !uuid(value.blockId) || !box(value.bbox)
    || typeof value.sourceQuote !== "string" || !value.sourceQuote.trim() || typeof value.sourceHash !== "string" || !/^[0-9a-f]{64}$/.test(value.sourceHash)) throw new Error("invalid_explanation_generation_source");
  return { documentVersionId: value.documentVersionId, pageId: value.pageId, blockId: value.blockId, bbox: value.bbox, sourceQuote: value.sourceQuote, sourceHash: value.sourceHash };
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuid(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function modes(value: unknown): value is Mode { return typeof value === "string" && ["hint", "concise", "step_by_step", "distractors", "simpler", "example", "mnemonic"].includes(value); }
function integer(value: unknown, minimum: number, maximum: number): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum; }
function box(value: unknown): value is [number, number, number, number] { return Array.isArray(value) && value.length === 4 && value.every((item) => typeof item === "number" && Number.isFinite(item)) && value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0 && value[0] + value[2] <= 1 && value[1] + value[3] <= 1; }
