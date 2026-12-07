import { chunkTexts, parseText, type ParsedBlock } from "./parser";
import type { DraftQuestion, QType } from "./types";
import type { ParseMode, ParseResult, QuestionMeta } from "./import-types";

const VALID_TYPES = new Set<QType>(["single", "multiple", "judge", "fill", "short"]);

interface AiPayload { questions?: unknown }

export interface ParseOrchestratorOptions {
  text: string;
  mode?: ParseMode;
  currentQuestions?: DraftQuestion[];
  currentQuestionMeta?: QuestionMeta[];
  editedBlockIds?: string[];
  deletedBlockIds?: string[];
  aiSkipReason?: string;
  maxRepairBlocks?: number;
  ai: (text: string, rawBlockId: string) => Promise<string | null>;
}

function normalizeQuestion(input: unknown): DraftQuestion | null {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  const stem = String(value.stem ?? "").trim();
  if (!stem) return null;
  const rawType = String(value.type ?? "short") as QType;
  return {
    type: VALID_TYPES.has(rawType) ? rawType : "short",
    stem,
    options: Array.isArray(value.options) ? value.options.map(String) : [],
    answer: String(value.answer ?? ""),
    explanation: value.explanation ? String(value.explanation) : undefined,
    chapter: value.chapter ? String(value.chapter) : undefined,
  };
}

function parseAiQuestions(content: string | null): DraftQuestion[] | null {
  if (!content) return null;
  try {
    const parsed = JSON.parse(content) as AiPayload;
    if (!Array.isArray(parsed.questions)) return null;
    return parsed.questions.map(normalizeQuestion).filter((q): q is DraftQuestion => Boolean(q));
  } catch (error) {
    if(error instanceof Error&&/^(energy_|account_banned|authentication_required)/.test(error.message))throw error;
    return null;
  }
}

function questionKey(question: DraftQuestion): string {
  return question.stem.replace(/\s/g, "").slice(0, 80);
}

function ruleMeta(block: ParsedBlock): QuestionMeta {
  return {
    source: "rule",
    confidence: block.confidence,
    warnings: block.warnings,
    rawBlockId: block.id,
    needsReview: block.confidence === "low",
  };
}

function aiMeta(rawBlockId: string): QuestionMeta {
  return {
    source: "ai",
    confidence: "low",
    warnings: ["ai_generated_review_required"],
    rawBlockId,
    needsReview: true,
  };
}

function chunkAllText(text: string, maxChars = 6000): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += maxChars) {
    chunks.push(text.slice(start, start + maxChars));
  }
  return chunks.length ? chunks : [text];
}

function buildFastResult(text: string, mode: ParseMode): ParseResult & { blocks: ParsedBlock[] } {
  const parsed = parseText(text);
  const questions: DraftQuestion[] = [];
  const questionMeta: QuestionMeta[] = [];
  for (const block of parsed.blocks) {
    if (!block.question) continue;
    questions.push(block.question);
    questionMeta.push(ruleMeta(block));
  }
  return {
    questions,
    questionMeta,
    blocks: parsed.blocks,
    stats: makeStats(questions, questionMeta, parsed.blocks, mode, ""),
  };
}

function makeStats(
  questions: DraftQuestion[],
  meta: QuestionMeta[],
  blocks: ParsedBlock[],
  mode: ParseMode,
  aiSkipReason: string,
) {
  return {
    total: questions.length,
    ruleQuestionCount: meta.filter((item) => item.source !== "ai").length,
    aiQuestionCount: meta.filter((item) => item.source === "ai").length,
    pendingCount: meta.filter((item) => item.needsReview).length,
    unrecognizedBlockCount: mode === "full_ai" && meta.some((item) => item.source === "ai")
      ? 0
      : blocks.filter((block) => !block.question && !meta.some((item) => item.source === "ai" && item.rawBlockId === block.id)).length,
    mode,
    aiSkipReason,
  };
}

export async function orchestrateParse(options: ParseOrchestratorOptions): Promise<ParseResult> {
  const mode = options.mode ?? "fast";
  const fast = buildFastResult(options.text, mode);
  if (mode === "fast") return fast;

  const fallback = (aiSkipReason: string): ParseResult => {
    const questions = options.currentQuestions ?? fast.questions;
    const questionMeta = options.currentQuestionMeta ?? fast.questionMeta;
    return { questions, questionMeta,
      stats: makeStats(questions, questionMeta, fast.blocks, mode, aiSkipReason) };
  };

  if (options.aiSkipReason) {
    return fallback(options.aiSkipReason);
  }

  if (mode === "full_ai") {
    const generated: DraftQuestion[] = [];
    const generatedMeta: QuestionMeta[] = [];
    const seen = new Set<string>();
    const chunks = chunkAllText(options.text);
    for (const [index, chunk] of chunks.entries()) {
      let parsed: DraftQuestion[] | null;
      try {
        parsed = parseAiQuestions(await options.ai(chunk, `full-${index + 1}`));
      } catch (error) {
    if(error instanceof Error&&/^(energy_|account_banned|authentication_required)/.test(error.message))throw error;
        return fallback("ai_failed");
      }
      if (!parsed) return fallback("invalid_ai_response");
      if (parsed.length === 0) return fallback("empty_ai_response");
      for (const question of parsed) {
        const key = questionKey(question);
        if (seen.has(key)) continue;
        seen.add(key);
        generated.push(question);
        generatedMeta.push(aiMeta(`full-${index + 1}`));
      }
    }
    if (!generated.length) return fallback("empty_ai_response");
    return {
      questions: generated,
      questionMeta: generatedMeta,
      stats: makeStats(generated, generatedMeta, fast.blocks, mode, ""),
    };
  }

  const currentByBlock = new Map<string, Array<{ q: DraftQuestion; meta: QuestionMeta }>>();
  options.currentQuestions?.forEach((q, index) => {
    const meta = options.currentQuestionMeta?.[index];
    if (!meta) return;
    const items = currentByBlock.get(meta.rawBlockId) ?? [];
    items.push({ q, meta });
    currentByBlock.set(meta.rawBlockId, items);
  });
  const edited = new Set(options.editedBlockIds ?? []);
  const deleted = new Set(options.deletedBlockIds ?? []);
  const targets = fast.blocks.filter((block) => block.confidence === "low" && !edited.has(block.id) && !deleted.has(block.id));
  const allowedTargets = new Set(targets.slice(0, options.maxRepairBlocks ?? Number.POSITIVE_INFINITY).map((block) => block.id));
  let skipReason = targets.length > allowedTargets.size ? "repair_limit" : "";
  const questions: DraftQuestion[] = [];
  const questionMeta: QuestionMeta[] = [];
  const seen = new Set<string>();

  const add = (q: DraftQuestion, meta: QuestionMeta) => {
    const key = questionKey(q);
    if (seen.has(key)) return;
    seen.add(key);
    questions.push(q);
    questionMeta.push(meta);
  };

  for (const block of fast.blocks) {
    if (deleted.has(block.id)) continue;
    const current = currentByBlock.get(block.id);
    if (!allowedTargets.has(block.id)) {
      if (current?.length) current.forEach((item) => add(item.q, item.meta));
      else if (block.question) add(block.question, ruleMeta(block));
      continue;
    }

    let repaired: DraftQuestion[] | null;
    try {
      repaired = parseAiQuestions(await options.ai(block.rawText, block.id));
    } catch (error) {
    if(error instanceof Error&&/^(energy_|account_banned|authentication_required)/.test(error.message))throw error;
      repaired = null;
      skipReason ||= "ai_failed";
    }
    if (!repaired) skipReason ||= "invalid_ai_response";
    else if (!repaired.length) skipReason ||= "empty_ai_response";

    const before = questions.length;
    repaired?.forEach((q) => add(q, aiMeta(block.id)));
    if (questions.length === before) {
      if (current?.length) current.forEach((item) => add(item.q, item.meta));
      else if (block.question) add(block.question, ruleMeta(block));
    }
  }

  return {
    questions,
    questionMeta,
    stats: makeStats(questions, questionMeta, fast.blocks, mode, skipReason),
  };
}

export { chunkTexts };
