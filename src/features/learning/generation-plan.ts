import {createHash} from "node:crypto";
/**
 * 出题资料 · 生成计划编排（设计 §6–§8 的落地入口）。
 *
 * 串起整条内核：SemanticChunk[] → QVS 打分 → 目标题量（自适应/自定义）→ 两级漏斗候选池
 * → Scheduler 按策略选定 K 个 Chunk → 首批最多三题，后续按 BATCH_SIZE(=8) 分批。
 *
 * 产出即「AI 将要阅读的 Chunk 分批方案」。每个 batch = 一次 MiniMax 调用 = 目标 chunkCount 道题
 * （一个任务最多一题；唯一 Chunk 不足时只安排有证据的不同角度，最多三个）。本模块不调用任何 AI，纯程序、确定性。
 */

import { type SemanticChunk } from "./chunking";
import { QVS_VERSION, scoreChunk } from "./qvs";
import { BATCH_SIZE, FIRST_BATCH_SIZE, computeEcu, normalizeCustomCount, planQuantity, resolveTargetCount, type EcuBreakdown, type QuantityPlan } from "./adaptive-count";
import { buildCandidatePool, rankChunks, scheduleChunks } from "./chunk-scheduler";
import { resolveGenerationStrategy, type GenerationStrategy } from "./generation-strategy";

export type ScoredSemanticChunk = SemanticChunk & { qvs: number; score: number; generationItemId?:string; angle?:string };

export type GenerationChunkBatch = {
  ordinal: number;
  /** 本批 Chunk 数 = 本批目标题数（≤ BATCH_SIZE）。 */
  chunkCount: number;
  chunks: ScoredSemanticChunk[];
};

export type MaterialGenerationPlan = {
  reserveBatches: GenerationChunkBatch[];
  maxAttempts: number;
  seed: number;
  strategy: GenerationStrategy;
  qvsVersion: typeof QVS_VERSION;
  /** 最终目标题量（自适应或自定义）。 */
  targetQuestions: number;
  /** 是否使用了自定义题量。 */
  customCount: boolean;
  ecu: EcuBreakdown;
  quantity: QuantityPlan;
  /** 候选池大小（两级漏斗第一级）。 */
  poolSize: number;
  /** 全量打分后的 Chunk（含 qvs、score），按 score 降序。 */
  scoredChunks: ScoredSemanticChunk[];
  batches: GenerationChunkBatch[];
};

export type PlanOptions = {
  usedItems?:ReadonlyArray<{chunkId:string;angle:string}>;
  strategy?: unknown;
  customCount?: unknown;
  seed?: number;
  batchSize?: number;
  firstBatchSize?: number;
};

/** 对全量 Chunk 打 QVS 分（纯程序）。 */
export function scoreChunks(chunks: readonly SemanticChunk[], seed = 0): ScoredSemanticChunk[] {
  return rankChunks(
    chunks.map((chunk) => ({ ...chunk, qvs: scoreChunk(chunk).qvs })),
    seed,
  );
}

/** 把选定的 Chunk 按 batchSize 顺序切成批次。 */
export function groupBatches<T>(chunks: readonly T[], batchSize: number = BATCH_SIZE): T[][] {
  const size = Math.max(1, Math.floor(batchSize));
  const out: T[][] = [];
  for (let i = 0; i < chunks.length; i += size) out.push(chunks.slice(i, i + size));
  return out;
}

/** 生成出题资料的完整 Chunk 分批计划。 */
export function planMaterialGeneration(chunks: readonly SemanticChunk[], options: PlanOptions = {}): MaterialGenerationPlan {
  const strategy = resolveGenerationStrategy(options.strategy);
  const seed = Number.isFinite(options.seed) ? (options.seed as number) : 0;
  const batchSize = BATCH_SIZE;

  const seen=new Set<string>();
  const uniqueScored = scoreChunks(chunks, seed).filter(c=>{const key=c.text.replace(/\s/g,'');if(!key||seen.has(key)||c.text.length>2000)return false;seen.add(key);return true;});
  // QVS ranks teaching richness; a short, reliable statement can support distinct angles.
  const scored=uniqueScored.filter(c=>c.qvs>=.30||(c.effectiveCharacters>=12&&c.effectiveCharacters<200&&scoreChunk(c).penalty===0));
  const targetQuestions = resolveTargetCount(scored.length?scored:chunks, options.customCount);
  const isCustom = normalizeCustomCount(options.customCount) !== undefined;

  const ecu = computeEcu(scored);
  let quantity = planQuantity(targetQuestions, scored.length, batchSize);

  const used=new Set((options.usedItems??[]).map(i=>`${i.chunkId}:${i.angle}`));
  const angles=(c:ScoredSemanticChunk)=>['understand','compare','apply'].filter(angle=>!used.has(`${c.chunkId}:${angle}`));
  const available=scored.filter(c=>angles(c).length);
  const virgin=available.filter(c=>!(options.usedItems??[]).some(i=>i.chunkId===c.chunkId));
  const pool = options.usedItems?.length?[...buildCandidatePool(virgin,targetQuestions,strategy,seed),...buildCandidatePool(available.filter(c=>!virgin.includes(c)),targetQuestions,strategy,seed)].slice(0,Math.ceil(2.5*targetQuestions)):buildCandidatePool(available, targetQuestions,strategy,seed);
  const initialSelection=scheduleChunks(pool,Math.min(targetQuestions,pool.length),strategy,seed);
  const initialIds=new Set(initialSelection.map(c=>c.chunkId));
  // The first target must satisfy coverage itself; reserve tasks cannot stand in for an unread final chapter.
  const remaining=pool.filter(c=>!initialIds.has(c.chunkId));
  const selected = strategy==='random'?pool:[...initialSelection,...scheduleChunks(remaining,remaining.length,strategy,seed)];
  const maxAttempts=8*Math.ceil(1.5*targetQuestions/8);
  const item=(chunk:ScoredSemanticChunk,angle:string):ScoredSemanticChunk=>({...chunk,angle,generationItemId:createHash('sha256').update(`${seed}:${chunk.chunkId}:${angle}`).digest('hex')});
  const fresh=selected.filter(c=>!(options.usedItems??[]).some(i=>i.chunkId===c.chunkId));
  const ordered=options.usedItems?.length?[...fresh,...selected.filter(c=>!fresh.includes(c))]:selected;
  const tasks=ordered.map(c=>item(c,angles(c)[0]));
  if(available.length<targetQuestions){
    for(let position=1;position<3;position++)for(const chunk of ordered){const angle=angles(chunk)[position];if(angle)tasks.push(item(chunk,angle));}
  }
  const bounded=tasks.slice(0,maxAttempts);
  const initial=bounded.slice(0,targetQuestions),reserve=bounded.slice(targetQuestions);
  const asBatches=(items:ScoredSemanticChunk[],offset=0):GenerationChunkBatch[]=>groupBatches(items,batchSize).map((group,ordinal)=>({ordinal:offset+ordinal,chunkCount:group.length,chunks:group}));
  const firstBatchSize=Math.max(1,Math.min(FIRST_BATCH_SIZE,Math.floor(options.firstBatchSize??FIRST_BATCH_SIZE)));
  const batches=initial.length?[
    {ordinal:0,chunkCount:Math.min(firstBatchSize,initial.length),chunks:initial.slice(0,firstBatchSize)},
    ...asBatches(initial.slice(firstBatchSize),1),
  ]:[];
  quantity={...quantity,questionSlots:initial.length,batchCount:batches.length,batchSizes:batches.map(b=>b.chunkCount),constrainedByAvailability:initial.length<targetQuestions};
  const reserveBatches=asBatches(reserve,batches.length);

  return {
    reserveBatches,maxAttempts,seed,
    strategy,
    qvsVersion: QVS_VERSION,
    targetQuestions,
    customCount: isCustom,
    ecu,
    quantity,
    poolSize: pool.length,
    scoredChunks: scored,
    batches,
  };
}
