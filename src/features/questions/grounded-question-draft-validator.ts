export type GroundedQuestionDraftIssue = {
  code: string;
  path: string;
};

export type GroundedQuestionDraftValidation =
  | { ok: true; issues: [] }
  | { ok: false; issues: [GroundedQuestionDraftIssue] };

/**
 * Schema handed to structured-generation adapters. The validator below remains
 * the deterministic publishing gate so a provider cannot bypass local rules.
 */
export const GROUNDED_QUESTION_DRAFT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "stem", "options", "answer", "rubric", "difficulty", "cognitive_level", "confidence", "sources"],
  properties: {
    type: { enum: ["single_choice", "multiple_choice", "true_false", "fill_blank", "short_answer", "essay", "calculation", "matching", "other"] },
    stem: { type: "string", minLength: 1, maxLength: 20_000 },
    options: { type: "array", maxItems: 8, items: {
      type: "object", additionalProperties: false, required: ["id", "text"],
      properties: {id: {type: "string", pattern: "^[A-Z]{1,3}$"}, text: {type: "string", minLength: 1, maxLength: 2000}},
    } },
    answer: { type: "array", minItems: 1, maxItems: 20, uniqueItems: true, items: {type: "string", minLength: 1} },
    rubric: { type: "object" },
    explanation: { type: "string", maxLength: 20_000 },
    difficulty: { type: "integer", minimum: 1, maximum: 5 },
    cognitive_level: { enum: ["remember", "understand", "apply", "analyze", "evaluate", "create"] },
    chapter: { type: "string", maxLength: 500 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    sources: { type: "array", minItems: 2, maxItems: 100, items: {
      type: "object", additionalProperties: false,
      required: ["document_version_id", "page_id", "block_id", "bbox", "source_quote", "source_hash", "relation"],
      properties: {
        document_version_id: {type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"},
        page_id: {type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"},
        block_id: {type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"},
        bbox: {type: "array", minItems: 4, maxItems: 4, items: {type: "number", minimum: 0, maximum: 1}},
        source_representation: {enum: ["text", "markdown"]},
        source_quote: {type: "string", minLength: 1, maxLength: 5000},
        source_hash: {type: "string", pattern: "^[0-9a-f]{64}$"},
        relation: {enum: ["supports_stem", "supports_answer", "supports_explanation"]},
      },
    } },
  },
} as const;

/** Batch generation returns an envelope; variants still return one draft. */
export const GROUNDED_QUESTION_GENERATION_JSON_SCHEMA = {
  type:'object',additionalProperties:false,required:['questions'],
  properties:{questions:{type:'array',maxItems:50,items:GROUNDED_QUESTION_DRAFT_JSON_SCHEMA}},
} as const;

const TYPES = new Set(["single_choice", "multiple_choice", "true_false", "fill_blank", "short_answer", "essay", "calculation", "matching", "other"]);
const COGNITIVE_LEVELS = new Set(["remember", "understand", "apply", "analyze", "evaluate", "create"]);
const SOURCE_RELATIONS = new Set(["supports_stem", "supports_answer", "supports_explanation"]);
const DRAFT_KEYS = new Set(["type", "stem", "options", "answer", "rubric", "explanation", "difficulty", "cognitive_level", "chapter", "confidence", "sources"]);
const SOURCE_KEYS = new Set(["source_representation", "document_version_id", "page_id", "block_id", "bbox", "source_quote", "source_hash", "relation"]);

/**
 * The one publishing seam for model-produced question drafts. It accepts only
 * JSON-shaped data and returns one stable, actionable refusal at a time.
 */
export function validateGroundedQuestionDraft(value: unknown): GroundedQuestionDraftValidation {
  const body=validateGroundedQuestionBody(value);
  if(!body.ok)return body;
  return validateSources((value as Record<string,unknown>).sources)??validateExplicitLayerOrder(value as Record<string,unknown>)??validateTcpHandshakeRole(value as Record<string,unknown>)??validateDensityAnswer(value as Record<string,unknown>)??{ok:true,issues:[]};
}

/** Model body validation before server-owned source references are attached. */
export function validateGroundedQuestionBody(value: unknown): GroundedQuestionDraftValidation {
  if (!record(value) || Object.keys(value).some((key) => !DRAFT_KEYS.has(key))) return fail("invalid_draft", "$");
  if (typeof value.type !== "string" || !TYPES.has(value.type)) return fail("invalid_question_type", "type");
  if (typeof value.stem !== "string" || !value.stem.trim() || value.stem.length > 20_000) return fail("invalid_stem", "stem");
  if (/正确答案\s*(?:为|是|:|：)|答案\s*(?:为|是)|(?<!的)答案\s*[:：]/.test(value.stem)) return fail("stem_answer_leak", "stem");
  if (!Array.isArray(value.options)) return fail("invalid_options", "options");
  if (!Array.isArray(value.answer)) return fail("invalid_answer", "answer");
  if (!record(value.rubric) || !jsonValue(value.rubric)) return fail("invalid_rubric", "rubric");
  if (typeof value.difficulty !== "number" || !Number.isSafeInteger(value.difficulty) || value.difficulty < 1 || value.difficulty > 5) return fail("invalid_difficulty", "difficulty");
  if (typeof value.cognitive_level !== "string" || !COGNITIVE_LEVELS.has(value.cognitive_level)) return fail("invalid_cognitive_level", "cognitive_level");
  if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return fail("invalid_confidence", "confidence");
  if (value.explanation !== undefined && (typeof value.explanation !== "string" || value.explanation.length > 20_000)) return fail("invalid_explanation", "explanation");
  if (value.chapter !== undefined && (typeof value.chapter !== "string" || value.chapter.length > 500)) return fail("invalid_chapter", "chapter");

  const choiceCheck = validateChoice(value.type, value.options, value.answer, value.stem);
  if (choiceCheck) return choiceCheck;
  return { ok: true, issues: [] };
}

function validateChoice(type: string, options: unknown[], answer: unknown[], stem: string): GroundedQuestionDraftValidation | undefined {
  const isChoice = type === "single_choice" || type === "multiple_choice";
  if (isChoice && (options.length < 2 || options.length > 8)) return fail("invalid_choice_option_count", "options");
  if (!isChoice && options.length > 8) return fail("invalid_option_count", "options");

  const ids = new Set<string>();
  const texts = new Set<string>();
  for (const [index, option] of options.entries()) {
    if (!record(option) || Object.keys(option).some((key) => key !== "id" && key !== "text")
      || typeof option.id !== "string" || !/^[A-Z]{1,3}$/.test(option.id)
      || typeof option.text !== "string" || !option.text.trim() || option.text.length > 2_000) return fail("invalid_option", `options[${index}]`);
    if (ids.has(option.id)) return fail("duplicate_option_id", `options[${index}].id`);
    ids.add(option.id);
    let normalizedText = option.text.normalize("NFKC").trim().replace(/\s+/g, " ");
    // For unordered composition, permuting the same explicit list is not a distractor.
    // Keep sequence/correspondence questions order-sensitive; do not infer synonyms.
    if (/组成|构成|包含|包括/.test(stem) && !/顺序|先后|依次|排列|排序|对应|分别|流程|步骤|从.+到/.test(stem)) {
      const members=normalizedText.split('、').map(member=>member.trim());
      if(members.length>1&&members.every(Boolean))normalizedText=members.sort().join('、');
    }
    if (texts.has(normalizedText)) return fail("duplicate_option_text", `options[${index}].text`);
    texts.add(normalizedText);
  }

  if (!answer.length || answer.length > 20 || answer.some((item) => typeof item !== "string" || !item.trim())) return fail("invalid_answer", "answer");
  if (isChoice && answer.some((item) => !ids.has(item as string))) return fail("answer_not_in_options", "answer");
  if (new Set(answer).size !== answer.length) return fail("duplicate_answer", "answer");
  if (type === "single_choice" && answer.length !== 1) return fail("single_choice_answer_count", "answer");
  if (type === "multiple_choice" && answer.length < 2) return fail("multiple_choice_answer_count", "answer");
  return undefined;
}

/** Narrow consistency check for material samples under an explicitly cited
 * density definition. Missing premises are not inferred or repaired. */
function validateDensityAnswer(value:Record<string,unknown>):GroundedQuestionDraftValidation|undefined {
 if(value.type!=='single_choice')return;
 const stem=String(value.stem).replace(/\s/g,'');
 if(/不正确|错误|是否正确|质量(?:为|等于)?(?:0|零)/.test(stem))return;
 const evidence=(value.sources as Array<Record<string,unknown>>).map(s=>String(s.source_quote)).join('').replace(/\s/g,'');
 const selected=(value.options as Array<{id:string;text:string}>).find(o=>(value.answer as string[])[0]===o.id);
 const answer=selected?.text.replace(/\s/g,'')??'';
 if(/同种物质在相同条件下/.test(stem)&&evidence.includes('在相同条件下密度相同')&&/^(?:质量相同时[，,]?)?(?:体积越[大小][，,]?)?密度越[大小][。.]?$/.test(answer))return fail('density_condition_conflict','answer');
 if(!/(?:物质|物体)/.test(stem)||!stem.includes('质量相同')||!stem.includes('体积不同'))return;
 if(!evidence.includes('密度等于质量除以体积'))return;
 if(/^(?:它们的?|两者的?)?密度(?:相同|相等)[。.]?$/.test(answer))return fail('density_answer_mismatch','answer');
}

/** RFC 9293 section 3.5: the basic handshake's SYN+ACK is sent by the
 * responding endpoint. Restrict this check to explicit single-client wording;
 * it is not a general semantic or network-protocol verifier. */
function validateTcpHandshakeRole(value:Record<string,unknown>):GroundedQuestionDraftValidation|undefined {
 if(value.type!=='single_choice')return;
 const stem=String(value.stem).replace(/\s/g,'');
 if(!/^(?:某)?客户端向服务器发起TCP连接(?:时)?[，,]?(?:需要)?依次(?:发送|发出)/.test(stem))return;
 const source=(value.sources as Array<Record<string,unknown>>).map(s=>String(s.source_quote)).join('');
 if(!/TCP/.test(source)||!source.includes('SYN'))return;
 const selected=(value.options as Array<{id:string;text:string}>).find(o=>(value.answer as string[])[0]===o.id);
 if(/(?:这一|上述|该)说法是否正确/.test(stem)&&selected&&/^(?:不正确|错误)/.test(selected.text.trim()))return;
 if(stem.includes('依次发出SYN、SYN+ACK、ACK')||stem.includes('依次发送SYN、SYN+ACK、ACK')||selected?.text.replace(/\s/g,'')==='SYN、SYN+ACK、ACK')return fail('tcp_handshake_role_mismatch','stem');
}

/** Check only explicitly enumerated layer orders; do not infer domain facts. */
function validateExplicitLayerOrder(value:Record<string,unknown>):GroundedQuestionDraftValidation|undefined {
 if(value.type!=='single_choice')return;
 const stem=String(value.stem).replace(/\s/g,'');
 const asked=stem.match(/^(.+?)从(上到下|下到上)的?第([一二三四五六七八九十]|[1-9][0-9]?)层/);
 if(!asked)return;
 const ordinal=Number(asked[3])||'一二三四五六七八九十'.indexOf(asked[3])+1;
 const sequences=new Map<string,{direction:string;layers:string[]}>();
 for(const source of value.sources as Array<Record<string,unknown>>){
  if(source.relation!=='supports_answer')continue;
  const quote=String(source.source_quote).replace(/\s/g,'');
  if(!quote.includes(asked[1]))continue;
  for(const match of quote.matchAll(/从(上到下|下到上)(?:依次)?为([^|。；;\n]+)/g)){
   const layers=match[2].split('、');
   if(layers.length<2||layers.length>20||!layers.every(layer=>/^[\p{L}0-9/]+层$/u.test(layer)))continue;
   sequences.set(JSON.stringify([match[1],layers]),{direction:match[1],layers});
  }
 }
 if(sequences.size!==1)return;
 const sequence=[...sequences.values()][0];if(ordinal>sequence.layers.length)return;
 const expected=sequence.layers[sequence.direction===asked[2]?ordinal-1:sequence.layers.length-ordinal];
 const selected=(value.options as Array<{id:string;text:string}>).find(option=>(value.answer as string[])[0]===option.id);
 // Compare literal layer names only. More elaborate option wording is unproved.
 if(selected&&/^[\p{L}0-9/]+层$/u.test(selected.text.trim())&&selected.text.trim()!==expected)return fail('ordered_answer_mismatch','answer');
}

function validateSources(value: unknown): GroundedQuestionDraftValidation | undefined {
  if (!Array.isArray(value) || value.length > 100) return fail("invalid_sources", "sources");
  const relations = new Set<string>();
  const unique = new Set<string>();
  for (const [index, source] of value.entries()) {
    if (!record(source) || Object.keys(source).some((key) => !SOURCE_KEYS.has(key))
      || !uuidV7(source.document_version_id) || !uuidV7(source.page_id) || !uuidV7(source.block_id)
      || (source.source_representation!==undefined && !["text","markdown"].includes(String(source.source_representation)))
      || !normalizedBox(source.bbox) || typeof source.source_quote !== "string" || !source.source_quote.trim() || source.source_quote.length > 5_000
      || typeof source.source_hash !== "string" || !/^[0-9a-f]{64}$/.test(source.source_hash)
      || typeof source.relation !== "string" || !SOURCE_RELATIONS.has(source.relation)) return fail("invalid_source", `sources[${index}]`);
    const key = `${source.block_id}:${source.relation}:${source.source_hash}`;
    if (unique.has(key)) return fail("duplicate_source", `sources[${index}]`);
    unique.add(key);
    relations.add(source.relation);
  }
  if (!relations.has("supports_stem")) return fail("missing_supports_stem", "sources");
  if (!relations.has("supports_answer")) return fail("missing_supports_answer", "sources");
  return undefined;
}

function fail(code: string, path: string): GroundedQuestionDraftValidation {
  return { ok: false, issues: [{ code, path }] };
}

function normalizedBox(value: unknown): value is [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return false;
  const [x, y, width, height] = value as [number, number, number, number];
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1;
}

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function jsonValue(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object" || ancestors.has(value)) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => jsonValue(item, ancestors))
    : record(value) && Object.values(value).every((item) => jsonValue(item, ancestors));
  ancestors.delete(value);
  return valid;
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
