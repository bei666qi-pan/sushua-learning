export type GroundedExplanationValidation = {
  ok: boolean;
  issues: Array<{ code: string; path: string }>;
};

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const EXPLANATION_KEYS = new Set(["content", "confidence", "sources"]);
const SOURCE_KEYS = new Set(["document_version_id", "page_id", "block_id", "bbox", "source_quote", "source_hash", "relation"]);

export const GROUNDED_EXPLANATION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["content", "confidence", "sources"],
  properties: {
    content: { type: "string", minLength: 1, maxLength: 20_000 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    sources: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["document_version_id", "page_id", "block_id", "bbox", "source_quote", "source_hash", "relation"],
      },
    },
  },
} as const;

/**
 * This deterministic gate protects the strict-grounding boundary before an
 * explanation can enter persistence or be shown to a learner.
 */
export function validateGroundedExplanation(value: unknown): GroundedExplanationValidation {
  if (!record(value)) return fail("invalid_explanation", "$");
  for (const key of Object.keys(value)) if (!EXPLANATION_KEYS.has(key)) return fail("unknown_field", key);
  if (typeof value.content !== "string" || !value.content.trim() || value.content.length > 20_000) return fail("invalid_content", "content");
  if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return fail("invalid_confidence", "confidence");
  if (!Array.isArray(value.sources) || value.sources.length > 20) return fail("invalid_sources", "sources");
  if (!value.sources.length) return fail("missing_supports_explanation", "sources");

  const unique = new Set<string>();
  for (const [index, source] of value.sources.entries()) {
    const path = `sources[${index}]`;
    if (!record(source)) return fail("invalid_source", path);
    for (const key of Object.keys(source)) if (!SOURCE_KEYS.has(key)) return fail("unknown_source_field", `${path}.${key}`);
    if (!uuid(source.document_version_id) || !uuid(source.page_id) || !uuid(source.block_id)) return fail("invalid_source_id", path);
    if (!box(source.bbox)) return fail("invalid_source_bbox", `${path}.bbox`);
    if (typeof source.source_quote !== "string" || !source.source_quote.trim() || source.source_quote.length > 5_000) return fail("invalid_source_quote", `${path}.source_quote`);
    if (typeof source.source_hash !== "string" || !HASH.test(source.source_hash)) return fail("invalid_source_hash", `${path}.source_hash`);
    if (source.relation !== "supports_explanation") return fail("invalid_source_relation", `${path}.relation`);
    const key = `${source.block_id}:${source.source_hash}:${source.source_quote}`;
    if (unique.has(key)) return fail("duplicate_source", path);
    unique.add(key);
  }
  return { ok: true, issues: [] };
}

function fail(code: string, path: string): GroundedExplanationValidation { return { ok: false, issues: [{ code, path }] }; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function uuid(value: unknown): value is string { return typeof value === "string" && UUID_V7.test(value); }
function box(value: unknown) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return false;
  const [x, y, width, height] = value as number[];
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1;
}
