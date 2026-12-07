import type { PostgresRuntime } from "@/db/postgres/runtime";
import {unresolvedOriginalVisual} from '../learning/original-structure';

type Actor = { learnerId: string; workspaceId: string };
type SourceRelation = "supports_stem" | "supports_answer" | "supports_explanation";

export type QuestionSourceInput = {
  sourceRepresentation?: "text" | "markdown";
  documentVersionId: string;
  pageId: string;
  blockId: string;
  bbox: [number, number, number, number];
  sourceQuote: string;
  sourceHash: string;
  relation: SourceRelation;
};

export type CreateQuestionVersionInput = {
  versionId: string;
  questionId: string;
  baseVersionId: string;
  stem: string;
  options: unknown[];
  answer: unknown[];
  rubric: Record<string, unknown>;
  explanation?: string;
  difficulty: number;
  cognitiveLevel: string;
  chapter?: string;
  confidence: number;
  sources: QuestionSourceInput[];
};

export type CreatedQuestionVersion = {
  id: string;
  version: number;
  previousVersionId: string;
};

export type CreateConcurrentQuestionVersionInput = CreateQuestionVersionInput & {
  confirmReviewed?: boolean;
  idempotencyKey: string;
  requestHash: string;
};

export type ConcurrentQuestionVersionResult = {
  status: "created" | "replayed";
  version: CreatedQuestionVersion;
};

const COGNITIVE_LEVELS = new Set(["remember", "understand", "apply", "analyze", "evaluate", "create"]);
const SOURCE_RELATIONS = new Set<SourceRelation>(["supports_stem", "supports_answer", "supports_explanation"]);

export function createQuestionWriteModule(runtime: PostgresRuntime) {
  const createNextVersionIfCurrent = async (actor: Actor, input: CreateConcurrentQuestionVersionInput): Promise<ConcurrentQuestionVersionResult> => {
    validate(actor, input);
    validateRequest(input);
    return runtime.withTenant(actor, async ({ query }) => {
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${actor.workspaceId}:${input.questionId}`]);
      const existing = await query<{ question_version_id: string; request_hash: string }>(
        `SELECT question_version_id,request_hash
           FROM question_version_requests
          WHERE workspace_id=$1 AND question_id=$2 AND idempotency_key=$3`,
        [actor.workspaceId, input.questionId, input.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== input.requestHash) throw new Error("question_version_idempotency_conflict");
        const version = await query<{ version: number }>(
          "SELECT version FROM question_versions WHERE workspace_id=$1 AND question_id=$2 AND id=$3",
          [actor.workspaceId, input.questionId, existing.rows[0].question_version_id],
        );
        if (!version.rows[0]) throw new Error("question_version_request_inconsistent");
        return {
          status: "replayed" as const,
          version: { id: existing.rows[0].question_version_id, version: version.rows[0].version, previousVersionId: input.baseVersionId },
        };
      }
      const question = await query<QuestionRow>(
        `SELECT q.id,q.origin,q.current_version_id,v.version
           FROM questions q
           JOIN question_versions v ON v.id=q.current_version_id
          WHERE q.workspace_id=$1 AND q.id=$2`,
        [actor.workspaceId, input.questionId],
      );
      const current = question.rows[0];
      if (!current) throw new Error("question_not_found");
      if (current.current_version_id !== input.baseVersionId) throw new Error("question_version_conflict");
      if (current.origin === "ai" && !hasAiSourceCoverage(input.sources)) throw new Error("ai_question_source_coverage_required");

      const version = current.version + 1;
      await query(
        `INSERT INTO question_versions(
           id,workspace_id,question_id,version,stem,options,answer,rubric,explanation,
           difficulty,cognitive_level,chapter,confidence,created_by_learner_id
         ) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14)`,
        [
          input.versionId, actor.workspaceId, input.questionId, version, input.stem,
          JSON.stringify(input.options), JSON.stringify(input.answer), JSON.stringify(input.rubric), input.explanation ?? null,
          input.difficulty, input.cognitiveLevel, input.chapter ?? null, input.confidence, actor.learnerId,
        ],
      );
      for (const source of input.sources) {
        await query(
          `INSERT INTO question_sources(
             question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation,source_representation
           ) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
          [
            input.versionId, actor.workspaceId, source.documentVersionId, source.pageId, source.blockId,
            JSON.stringify(source.bbox), source.sourceQuote, source.sourceHash, source.relation, source.sourceRepresentation??"text",
          ],
        );
      }
      const switched = await query(
        `UPDATE questions SET current_version_id=$1
          WHERE workspace_id=$2 AND id=$3 AND current_version_id=$4`,
        [input.versionId, actor.workspaceId, input.questionId, input.baseVersionId],
      );
      if (switched.rowCount !== 1) throw new Error("question_version_conflict");
      await query(
        `INSERT INTO question_version_requests(
           workspace_id,question_id,idempotency_key,request_hash,question_version_id,created_by_learner_id
         ) VALUES($1,$2,$3,$4,$5,$6)`,
        [actor.workspaceId, input.questionId, input.idempotencyKey, input.requestHash, input.versionId, actor.learnerId],
      );
      // A manual edit may be saved, but a missing source figure still cannot
      // become a learnable question merely by editing its answer.
      if(input.confirmReviewed&&!unresolvedOriginalVisual(input.rubric))await query("SELECT confirm_question_v1($1,$2,$3)",[input.questionId,input.versionId,`edit:${input.idempotencyKey}`]);
      return {
        status: "created" as const,
        version: { id: input.versionId, version, previousVersionId: input.baseVersionId },
      };
    });
  };

  return {
    async createNextVersion(actor: Actor, input: CreateQuestionVersionInput): Promise<CreatedQuestionVersion> {
      const result = await createNextVersionIfCurrent(actor, {
        ...input,
        idempotencyKey: `legacy:${input.versionId}`,
        requestHash: "0".repeat(64),
      });
      return result.version;
    },
    createNextVersionIfCurrent,
  };
}

type QuestionRow = { id: string; origin: "user" | "ai" | "legacy" | "variant"; current_version_id: string; version: number };

function validate(actor: Actor, input: CreateQuestionVersionInput) {
  assertUuidV7(actor.learnerId, "invalid_question_learner");
  assertUuidV7(actor.workspaceId, "invalid_question_workspace");
  assertUuidV7(input.versionId, "invalid_question_version_id");
  assertUuidV7(input.questionId, "invalid_question_id");
  assertUuidV7(input.baseVersionId, "invalid_question_base_version_id");
  if (!input.stem.trim() || input.stem.length > 20_000) throw new Error("invalid_question_stem");
  if (!Array.isArray(input.options) || !isJsonValue(input.options)) throw new Error("invalid_question_options");
  if (!Array.isArray(input.answer) || !isJsonValue(input.answer)) throw new Error("invalid_question_answer");
  if (!isPlainRecord(input.rubric) || !isJsonValue(input.rubric)) throw new Error("invalid_question_rubric");
  if (input.explanation !== undefined && (typeof input.explanation !== "string" || input.explanation.length > 20_000)) throw new Error("invalid_question_explanation");
  if (!Number.isSafeInteger(input.difficulty) || input.difficulty < 1 || input.difficulty > 5) throw new Error("invalid_question_difficulty");
  if (!COGNITIVE_LEVELS.has(input.cognitiveLevel)) throw new Error("invalid_question_cognitive_level");
  if (input.chapter !== undefined && (typeof input.chapter !== "string" || input.chapter.length > 500)) throw new Error("invalid_question_chapter");
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) throw new Error("invalid_question_confidence");
  if (!Array.isArray(input.sources) || input.sources.length > 100) throw new Error("invalid_question_sources");
  const unique = new Set<string>();
  for (const source of input.sources) {
    if (!source || typeof source !== "object"
      || !uuidV7(source.documentVersionId) || !uuidV7(source.pageId) || !uuidV7(source.blockId)
      || !Array.isArray(source.bbox) || source.bbox.length !== 4 || !normalizedBox(source.bbox)
      || (source.sourceRepresentation!==undefined && !["text","markdown"].includes(source.sourceRepresentation))
      || typeof source.sourceQuote !== "string" || !source.sourceQuote.trim() || source.sourceQuote.length > 5_000
      || typeof source.sourceHash !== "string" || !/^[0-9a-f]{64}$/.test(source.sourceHash)
      || !SOURCE_RELATIONS.has(source.relation)) throw new Error("invalid_question_sources");
    const key = `${source.blockId}:${source.relation}:${source.sourceHash}`;
    if (unique.has(key)) throw new Error("invalid_question_sources");
    unique.add(key);
  }
}

function validateRequest(input: CreateConcurrentQuestionVersionInput) {
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) throw new Error("invalid_question_idempotency_key");
  if (!/^[0-9a-f]{64}$/.test(input.requestHash)) throw new Error("invalid_question_request_hash");
}

function hasAiSourceCoverage(sources: QuestionSourceInput[]) {
  const relations = new Set(sources.map((source) => source.relation));
  return relations.has("supports_stem") && relations.has("supports_answer");
}

function normalizedBox(value: unknown[]): value is [number, number, number, number] {
  if (!value.every((item) => typeof item === "number" && Number.isFinite(item))) return false;
  const [x, y, width, height] = value as [number, number, number, number];
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object" || ancestors.has(value)) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, ancestors))
    : isPlainRecord(value) && Object.values(value).every((item) => isJsonValue(item, ancestors));
  ancestors.delete(value);
  return valid;
}

function assertUuidV7(value: string, code: string) {
  if (!uuidV7(value)) throw new Error(code);
}

function uuidV7(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
