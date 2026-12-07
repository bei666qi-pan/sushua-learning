/**
 * 题量决策（设计 §7）。
 *
 * 硬约束：
 *  - 自适应题量用 Effective Content Units（ECU）近似知识点数量，全部来自 Chunk 统计，
 *    不做精确知识点识别、不调 AI（否则会逼 AI 通读，违反总则 4）。
 *  - 有效内容量决定基础题量 → 内容密度微调 → 钳制在 [3,40]。
 *  - 自定义题量优先，且不受 [3,40] 钳制。
 *  - 唯一 Chunk 不足时不得把自适应目标降到 3 以下；题槽按目标过采样，由调用方复用 Chunk。
 */

/** 自适应题量与换算参数（设计 §10 参数表）。 */
export const ECU_DIVISOR = 700;
export const ECU_PER_QUESTION = 3;
export const HIGH_SIGNAL_QVS = 0.6;
export const BASELINE_DENSITY = 0.8;
export const DENSITY_FACTOR_MIN = 0.85;
export const DENSITY_FACTOR_MAX = 1.2;
export const ADAPTIVE_COUNT_MIN = 3;
export const ADAPTIVE_COUNT_MAX = 40;
export const YIELD = 0.85;
export const MAX_OVERSAMPLE = 1.5;
export const BATCH_SIZE = 8;
export const FIRST_BATCH_SIZE = 3;

/** 题量计算需要的最小 Chunk 形状；SemanticChunk（含 qvs）结构上满足它。 */
export type CountableChunk = {
  effectiveCharacters: number;
  charCount: number;
  hasTable: boolean;
  hasFormula: boolean;
  chapterIndex: number;
  qvs?: number;
  text?: string;
};

export type EcuBreakdown = {
  effectiveCharacters: number;
  volumeUnits: number;
  structuralUnits: number;
  chapterCount: number;
  ecu: number;
  contentDensity: number;
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** ECU：内容体量项 + 结构项（章、表、公式、高信号 Chunk）。 */
export function computeEcu(input: readonly CountableChunk[]): EcuBreakdown {
  const seen = new Set<string>();
  const chunks=input.filter(c=>{if(!c.text)return true;const key=c.text.replace(/\s/g,'');if(seen.has(key))return false;seen.add(key);return true;});
  const effectiveCharacters = chunks.reduce((n, c) => n + Math.max(0, c.effectiveCharacters), 0);
  const charCount = chunks.reduce((n, c) => n + Math.max(0, c.charCount), 0);
  const chapters = new Set(chunks.map((c) => c.chapterIndex));
  const chapterCount = chapters.size;
  const structuralUnits = chapterCount + chunks.filter(c=>c.hasTable||c.hasFormula||(c.qvs??0)>=HIGH_SIGNAL_QVS).length;
  const volumeUnits = effectiveCharacters / ECU_DIVISOR;
  return {
    effectiveCharacters,
    volumeUnits,
    structuralUnits,
    chapterCount,
    ecu: volumeUnits + structuralUnits,
    contentDensity: charCount > 0 ? effectiveCharacters / charCount : 0,
  };
}

/** 自适应题量：ECU → 基础题量 → 密度微调 → 钳制 [3,40]。 */
export function adaptiveTargetCount(chunks: readonly CountableChunk[]): number {
  if (!chunks.length) return 0;
  const ecu = computeEcu(chunks);
  const baseCount = ecu.ecu / ECU_PER_QUESTION;
  const densityFactor = clamp(ecu.contentDensity / BASELINE_DENSITY, DENSITY_FACTOR_MIN, DENSITY_FACTOR_MAX);
  const adjusted = Math.round(baseCount * densityFactor);
  return clamp(adjusted, ADAPTIVE_COUNT_MIN, ADAPTIVE_COUNT_MAX);
}

/** 归一化自定义题量：正整数才生效，否则回退自适应。 */
export function normalizeCustomCount(value: unknown): number | undefined {
  if(value===undefined)return undefined;
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>100)throw Error('invalid_learning_count');
  return value;
}

/** 最终目标题量：自定义优先（不钳制），否则自适应。 */
export function resolveTargetCount(chunks: readonly CountableChunk[], customCount?: unknown): number {
  const custom = normalizeCustomCount(customCount);
  if (custom !== undefined) return custom;
  return adaptiveTargetCount(chunks);
}

export type QuantityPlan = {
  targetQuestions: number;
  /** 需要送入 AI 阅读的**唯一**候选 Chunk 数（K），受可用 Chunk 数限制。 */
  candidateChunks: number;
  /**
   * 实际排入批次的 1:1 题槽数。唯一 Chunk 不够撑起目标时，不把目标下调，
   * 而是用已选 Chunk 轮询复用填满（题槽可大于 candidateChunks）。
   */
  questionSlots: number;
  batchSize: number;
  batchCount: number;
  /** 每个 batch 的题槽数（末批可不足 BATCH_SIZE）。 */
  batchSizes: number[];
  /** 可用唯一 Chunk 是否少于过采样后的期望 K。 */
  constrainedByAvailability: boolean;
};

function batchSizesFor(slots: number, batchSize: number): number[] {
  if (slots <= 0) return [];
  const batchCount = Math.ceil(slots / batchSize);
  const batchSizes: number[] = [];
  let left = slots;
  for (let i = 0; i < batchCount; i += 1) {
    const size = Math.min(batchSize, left);
    batchSizes.push(size);
    left -= size;
  }
  return batchSizes;
}

/**
 * 题量 → 唯一 Chunk 数 → 题槽 → batch 换算（设计 §7.3）。
 * 唯一 K 仍按可用 Chunk 收口；自适应/自定义的**目标题量本身**不得被 Chunk 数下调。
 * 唯一 Chunk < 目标时，questionSlots 取过采样期望值，由调用方轮询复用 Chunk 填满。
 */
export function planQuantity(targetQuestions: number, availableChunks: number, batchSize: number = BATCH_SIZE): QuantityPlan {
  const target = Math.max(0, Math.floor(targetQuestions));
  const empty = { targetQuestions: target, candidateChunks: 0, questionSlots: 0, batchSize, batchCount: 0, batchSizes: [] as number[], constrainedByAvailability: availableChunks <= 0 && target > 0 };
  if (target <= 0 || availableChunks <= 0) return empty;
  const desired = target;
  const candidateChunks = Math.min(target, availableChunks);
  const questionSlots = Math.min(target, availableChunks * 3);
  const constrainedByAvailability = questionSlots < desired;
  const batchSizes = batchSizesFor(questionSlots, batchSize);
  return { targetQuestions: target, candidateChunks, questionSlots, batchSize, batchCount: batchSizes.length, batchSizes, constrainedByAvailability };
}
