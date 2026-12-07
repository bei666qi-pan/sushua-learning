import {hasDuplicatedGlyphs} from '../documents/source-text-quality';
/**
 * QVS · Question Value Score（设计 §5）。
 *
 * 硬约束：
 *  - 纯程序计算，严禁调用任何 AI/模型；成本近乎为零、确定性、可离线复现。
 *  - 只回答「单个 Chunk 本身值不值得出题」；绝不含章节覆盖 / 抽样 / 配额逻辑
 *    （那些属于 Scheduler，见 chunk-scheduler.ts）。
 *
 * qvs ∈ [0,1]，带 QVS_VERSION 以便调参后离线重算。
 */

/** 打分版本；调整词库或权重后必须递增，便于 document_chunks.qvs_version 迁移重算。 */
export const QVS_VERSION = "sushua.qvs.v2.3" as const;

/** 各信号权重，和为 1（设计 §10 参数表）。 */
export type QvsWeights = {
  keyword: number;
  structure: number;
  density: number;
  length: number;
  position: number;
};

export const DEFAULT_QVS_WEIGHTS: QvsWeights = {
  keyword: 0.35,
  structure: 0.2,
  density: 0.2,
  length: 0.15,
  position: 0.1,
};

/** 强考点信号词（Tier A，权重 3）：命中越多说明越可能是定义/考点/分类等出题富矿。 */
const TIER_A_KEYWORDS = [
  "定义", "概念", "是指", "公式", "定理", "定律", "考点", "重点", "难点",
  "分类", "类型", "种类", "原则", "特征", "特点", "区别", "比较", "作用",
  "意义", "功能", "步骤", "方法", "流程", "条件", "要素", "构成",
] as const;

/** 结构/逻辑信号词（Tier B，权重 2）：论证/举例/序号等，说明内容成体系。 */
const TIER_B_KEYWORDS = [
  "首先", "其次", "最后", "因此", "所以", "由于", "但是", "然而", "例如", "比如",
] as const;

const TIER_A_WEIGHT = 3;
const TIER_B_WEIGHT = 2;
/** keywordScore 归一基线：需要少量命中即接近饱和，长 Chunk 需按比例更多命中，避免长块天然占便宜。 */
const KEYWORD_BASELINE = 3;
const KEYWORD_LENGTH_DIVISOR = 500;
/** 高置信门槛：低于此值的 OCR 置信度开始扣分。 */
const CONFIDENCE_FLOOR = 0.7;
/** 极低唯一字符占比视为高度重复（样板/表格填充），触发惩罚。 */
const REPETITION_FLOOR = 0.15;

/** scoreChunk 需要的最小 Chunk 形状；SemanticChunk 结构上满足它。 */
export type QvsInput = {
  text: string;
  charCount: number;
  effectiveCharacters: number;
  hasHeading: boolean;
  hasTable: boolean;
  hasFormula: boolean;
  hasList: boolean;
  isChapterStart: boolean;
  /** 该 Chunk 内 block 最低置信度；非 OCR 文档传 1。 */
  ocrConfidenceMin: number;
  measuredConfidenceMin?: number | null;
  measuredConfidenceDeficit?: number | null;
  /** 可选：样板字符占比（页眉/页脚/目录等），0..1。 */
  boilerplateRatio?: number;
};

export type QvsBreakdown = {
  qvs: number;
  keywordScore: number;
  structureScore: number;
  densityScore: number;
  lengthScore: number;
  positionScore: number;
  penalty: number;
  weightedHits: number;
  nonspaceRatio: number;
  uniqueRatio: number;
};

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function countOccurrences(text: string, term: string): number {
  if (!term) return 0;
  let hits = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf(term, from);
    if (at < 0) return hits;
    hits += 1;
    from = at + term.length;
  }
}

function keywordSignal(text: string, effectiveCharacters: number): { score: number; weightedHits: number } {
  let weightedHits = 0;
  for (const term of TIER_A_KEYWORDS) weightedHits += TIER_A_WEIGHT * Math.min(2, countOccurrences(text, term));
  for (const term of TIER_B_KEYWORDS) weightedHits += TIER_B_WEIGHT * Math.min(2, countOccurrences(text, term));
  const expected = KEYWORD_BASELINE + effectiveCharacters / KEYWORD_LENGTH_DIVISOR;
  return { score: clamp01(weightedHits / Math.max(1, expected)), weightedHits };
}

function structureSignal(input: QvsInput): number {
  let score = 0;
  if (input.hasTable) score += 0.3;
  if (input.hasFormula) score += 0.3;
  if (input.hasList) score += 0.2;
  if (input.hasHeading) score += 0.2;
  return Math.min(1, score);
}

function densitySignal(input: QvsInput): { score: number; nonspaceRatio: number; uniqueRatio: number } {
  const charCount = Math.max(1, input.charCount);
  const effective = Math.max(0, input.effectiveCharacters);
  const nonspaceRatio = clamp01(effective / charCount);
  const terms=input.text.match(/[\p{L}\p{N}]{2,16}/gu)??[];
  const distinct=new Set(terms).size;
  const uniqueRatio=terms.length?distinct/terms.length:0;
  // Repetition reduces effective information without confusing Chinese character diversity with knowledge density.
  const repetitionFactor=terms.length>8?Math.max(.25,Math.min(1,uniqueRatio*2)):1;
  return {score:clamp01(nonspaceRatio*repetitionFactor),nonspaceRatio,uniqueRatio};
}

/** 长度价值：过短语境不足重罚，800–1200 满分，超 2000 因超出 1 题所需而回落（设计 §5）。 */
function lengthSignal(effectiveCharacters: number): number {
  const len = effectiveCharacters;
  if (len <= 0) return 0;
  if (len < 200) return 0.5 * (len / 200);
  if (len < 800) return 0.5 + 0.5 * ((len - 200) / 600);
  if (len <= 1200) return 1;
  if (len <= 2000) return 1 - 0.3 * ((len - 1200) / 800);
  return Math.max(0.4, 0.7 - 0.3 * Math.min(1, (len - 2000) / 2000));
}

function positionSignal(input: QvsInput): number {
  return input.isChapterStart ? 1 : 0.3;
}

function penalties(input: QvsInput, uniqueRatio: number): number {
  let penalty = hasDuplicatedGlyphs(input.text)?1:0;
  if (input.measuredConfidenceDeficit !== undefined && input.measuredConfidenceDeficit !== null && Number.isFinite(input.measuredConfidenceDeficit)) {
    penalty += Math.max(0, input.measuredConfidenceDeficit) * 0.6;
  } else {
    const conf = input.measuredConfidenceMin === undefined ? input.ocrConfidenceMin : input.measuredConfidenceMin;
    if (conf !== null && Number.isFinite(conf) && conf < CONFIDENCE_FLOOR) penalty += (CONFIDENCE_FLOOR - conf) * 0.6;
  }
  const replacement = countOccurrences(input.text, "\uFFFD");
  if (replacement > 0) penalty += Math.min(0.5, (replacement / Math.max(1, input.charCount)) * 5);
  if (uniqueRatio < REPETITION_FLOOR) penalty += (REPETITION_FLOOR - uniqueRatio) * 2;
  if (input.boilerplateRatio && input.boilerplateRatio > 0) penalty += Math.min(0.4, input.boilerplateRatio * 0.5);
  return penalty;
}

/** 对一个 Chunk 打 QVS 分。确定性、无副作用、无 AI。 */
export function scoreChunk(input: QvsInput, weights: QvsWeights = DEFAULT_QVS_WEIGHTS): QvsBreakdown {
  const keyword = keywordSignal(input.text, input.effectiveCharacters);
  const structureScore = structureSignal(input);
  const density = densitySignal(input);
  const lengthScore = lengthSignal(input.effectiveCharacters);
  const positionScore = positionSignal(input);
  const penalty = penalties(input, density.uniqueRatio);
  const weighted =
    weights.keyword * keyword.score +
    weights.structure * structureScore +
    weights.density * density.score +
    weights.length * lengthScore +
    weights.position * positionScore;
  return {
    qvs: clamp01(weighted - penalty),
    keywordScore: keyword.score,
    structureScore,
    densityScore: density.score,
    lengthScore,
    positionScore,
    penalty,
    weightedHits: keyword.weightedHits,
    nonspaceRatio: density.nonspaceRatio,
    uniqueRatio: density.uniqueRatio,
  };
}

/** 便捷入口：只取最终分数。 */
export function chunkQvs(input: QvsInput, weights?: QvsWeights): number {
  return scoreChunk(input, weights).qvs;
}
