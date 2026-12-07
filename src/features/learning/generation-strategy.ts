/**
 * 出题策略（设计 §6.1）——「怎么出」的策略，与「出多少」（题量，见 adaptive-count.ts）正交。
 *
 * 注意：这与旧的 GenerationIntent（round/count/coverage，表达题量意图）不是同一维度。
 * 新模型里：题量 = 自适应或自定义（adaptive-count.ts）；策略 = 如何从候选池挑选 Chunk（本文件）。
 */

export const GENERATION_STRATEGIES = ["coverage", "priority", "random"] as const;
export type GenerationStrategy = (typeof GENERATION_STRATEGIES)[number];

/** 默认策略：均匀覆盖（设计 §6.1）。 */
export const DEFAULT_GENERATION_STRATEGY: GenerationStrategy = "coverage";

export const GENERATION_STRATEGY_OPTIONS = [
  { value: "coverage" as const, label: "均匀覆盖", description: "各章尽量都抽到，覆盖全面（默认）。" },
  { value: "priority" as const, label: "重点优先", description: "向定义、公式、核心概念等高分内容多抽。" },
  { value: "random" as const, label: "随机练习", description: "在全部高质量内容中加权随机抽取。" },
];

export function isGenerationStrategy(value: unknown): value is GenerationStrategy {
  return value === "coverage" || value === "priority" || value === "random";
}

export function resolveGenerationStrategy(value: unknown): GenerationStrategy {
  return isGenerationStrategy(value) ? value : DEFAULT_GENERATION_STRATEGY;
}
