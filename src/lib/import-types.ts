import type { DraftQuestion } from "./types";

export type ParseMode = "fast" | "repair" | "full_ai";
export type QuestionSource = "rule" | "ai" | "manual";

export interface QuestionMeta {
  source: QuestionSource;
  confidence: "high" | "low";
  warnings: string[];
  rawBlockId: string;
  needsReview: boolean;
}

export interface ParseStats {
  total: number;
  ruleQuestionCount: number;
  aiQuestionCount: number;
  pendingCount: number;
  unrecognizedBlockCount: number;
  mode: ParseMode;
  aiSkipReason: string;
}

export interface ParseResult {
  questions: DraftQuestion[];
  questionMeta: QuestionMeta[];
  stats: ParseStats;
}
