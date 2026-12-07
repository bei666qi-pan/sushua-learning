/**
 * Scheduler · 出题调度器（设计 §6）。
 *
 * 职责：消费 QVS，负责「覆盖 + 抽样 + 题量落地」，从全量 Chunk 里选出最终 K 个供 AI 阅读的 Chunk。
 * 硬约束：
 *  - 章节覆盖 / 分层 / 配额 / 扰动全部在这里，绝不混进 QVS（总则 3）。
 *  - 两级漏斗控制 AI 阅读量（总则 4）：全量打分（廉价）→ 候选池 Top-N → 调度选定 K。
 *  - 扰动与随机抽样都是确定性的（同 seed 同结果），保证可复现。
 */

import type { GenerationStrategy } from "./generation-strategy";

export const POOL_FACTOR = 2.5;
export const POOL_MAX = 250;
export const JITTER_EPS = 0.08;
/** random 策略只在 QVS 达到该阈值的高质量 Chunk 中抽样。 */
export const RANDOM_MIN_QVS = 0.3;

/** 调度所需的最小 Chunk 形状；带 qvs 的 SemanticChunk 结构上满足它。 */
export type SchedulableChunk = {
  chunkId: string;
  chapterIndex: number;
  chapterLabel?: string;
  pageStart: number;
  pageEnd: number;
  qvs: number;
};

export type ScoredChunk<T> = T & { score: number };

/** FNV-1a → uint32。 */
function fnv1a(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 确定性抖动噪声 ∈ [-1,1]。 */
function hashNoise(key: string): number {
  return (fnv1a(key) / 0xffffffff) * 2 - 1;
}

/** mulberry32 种子随机数发生器（确定性）。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 对全部 Chunk 施加确定性扰动排序键 score' = qvs × (1 + ε·noise)，按降序返回副本。 */
export function rankChunks<T extends SchedulableChunk>(chunks: readonly T[], seed = 0): ScoredChunk<T>[] {
  return chunks
    .map((chunk) => ({ ...chunk, score: Math.max(0, chunk.qvs) * (1 + JITTER_EPS * hashNoise(`${chunk.chunkId}:${seed}`)) }))
    .sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0));
}

/** Strategy-aware funnel: a global top-N must never discard chapter representatives. */
export function buildCandidatePool<T extends SchedulableChunk>(ranked: readonly ScoredChunk<T>[], targetChunks: number, strategy: GenerationStrategy='coverage', seed=0): ScoredChunk<T>[] {
  const k=Math.max(0,Math.floor(targetChunks));
  const eligible=ranked.filter(c=>c.qvs>=RANDOM_MIN_QVS);
  const n=Math.min(eligible.length,Math.ceil(k*POOL_FACTOR));
  if(!n)return [];
  return scheduleChunks(eligible,n,strategy,seed);
}
function groups<T extends SchedulableChunk>(pool:readonly ScoredChunk<T>[]){
 const out=new Map<number,ScoredChunk<T>[]>();
 for(const c of pool){const list=out.get(c.chapterIndex)??[];list.push(c);out.set(c.chapterIndex,list);}
 return [...out.entries()].sort((a,b)=>a[0]-b[0]).map(([,list])=>list.sort((a,b)=>b.score-a.score||a.chunkId.localeCompare(b.chunkId)));
}
function spread<T>(items:T[],n:number):T[]{
 if(n>=items.length)return [...items];
 return Array.from({length:n},(_,i)=>items[Math.floor((i+.5)*items.length/n)]);
}
function interleave<T>(lists:T[][]):T[]{
 const out:T[]=[];for(let i=0;lists.some(l=>i<l.length);i++)for(const list of lists)if(i<list.length)out.push(list[i]);return out;
}
export function scheduleChunks<T extends SchedulableChunk>(pool: readonly ScoredChunk<T>[], targetChunks:number,strategy:GenerationStrategy,seed=0):ScoredChunk<T>[] {
 const unique=[...new Map(pool.filter(c=>c.qvs>=RANDOM_MIN_QVS).map(c=>[c.chunkId,c])).values()];
 const k=Math.max(0,Math.min(Math.floor(targetChunks),unique.length));if(!k)return [];
 if(strategy==='random'){
  const rng=mulberry32(fnv1a(`random:${seed}`));
  return [...unique].sort((a,b)=>a.chunkId.localeCompare(b.chunkId)).map(c=>({c,key:-Math.log(Math.max(Number.MIN_VALUE,rng()))/c.qvs})).sort((a,b)=>a.key-b.key).slice(0,k).map(x=>x.c);
 }
 const chapters=groups(unique);
 if(strategy==='coverage')return interleave(k<chapters.length?spread(chapters,k):chapters).slice(0,k);
 const selected:ScoredChunk<T>[]=[];
 for(const list of spread(chapters,Math.min(chapters.length,Math.floor(k*.25))))selected.push(list[0]);
 const chosen=new Set(selected.map(c=>c.chunkId));
 const weights=chapters.map(list=>Math.sqrt(list.reduce((n,c)=>n+Math.max(1,Number((c as SchedulableChunk & {effectiveCharacters?:number}).effectiveCharacters??1)),0))*list.reduce((n,c)=>n+c.qvs,0)/list.length);
 const assigned=chapters.map(list=>list.filter(c=>chosen.has(c.chunkId)).length);
 while(selected.length<k){
  let best=-1,bestWeight=-1;
  for(let i=0;i<chapters.length;i++)if(chapters[i].some(c=>!chosen.has(c.chunkId))&&weights[i]/(assigned[i]+1)>bestWeight){best=i;bestWeight=weights[i]/(assigned[i]+1);}
  if(best<0)break;const c=chapters[best].find(c=>!chosen.has(c.chunkId))!;selected.push(c);chosen.add(c.chunkId);assigned[best]++;
 }
 return interleave(groups(selected));
}
