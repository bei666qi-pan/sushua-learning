import {isImageEvidence} from '../documents/image-evidence';
import {tableTaskFocus} from './table-task-focus';
/** V2: send every bounded block fragment; task count is independent of source fragment count. */
import type { GroundingSource } from "../questions/grounding-source-module";
import { buildChunks, type ChunkBlockInput } from "./chunking";
import { QVS_VERSION } from "./qvs";
import { planMaterialGeneration, type ScoredSemanticChunk } from "./generation-plan";
import { resolveGenerationStrategy, type GenerationStrategy } from "./generation-strategy";

export type LearningSource = GroundingSource & {
  pageNumber: number;
  markdown?: string | null;
  imageObjectKey?:string;
  tableStructure?: unknown;
  headingLevel?:number;
  confidence?:number;
  readingOrder?:number;
  formulaLatex?:string;
  chapter?: string;
  blockType?: string;
  sourceStartMs?: number | null;
  sourceEndMs?: number | null;
  /** 该 source 所属语义 Chunk 的稳定 id（source_chunk_id 溯源）。 */
  chunkId?: string;
};

export type MaterialBatch = { ordinal: number; title: string; count: number; sources: LearningSource[] };

/** Join only touching/overlapping ranges; never include an unread gap or another block. */
export function coalesceGenerationRanges(spans: Array<{blockId:string;start:number;end:number}>) {
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && previous.blockId === span.blockId && span.start >= previous.start && span.start <= previous.end) {
      previous.end = Math.max(previous.end, span.end);
    } else merged.push({...span});
  }
  return merged;
}

export type MaterialBatchPlan = {
  reserveBatches: MaterialBatch[];
  maxAttempts: number;
  seed: number;
  strategy: GenerationStrategy;
  targetQuestions: number;
  customCount: boolean;
  ecu: number;
  candidateChunks: number;
  qvsVersion: string;
  /** 打分后的全量 Chunk（供 store_document_chunks_v1 落库）。 */
  scoredChunks: ScoredSemanticChunk[];
  batches: MaterialBatch[];
};

export type MaterialBatchOptions = {
  firstBatchSize?: number;
  usedItems?:ReadonlyArray<{chunkId:string;angle:string}>;
  documentVersionId: string;
  strategy?: unknown;
  customCount?: unknown;
  seed?: number;
};

/** Keep question blocks out of the material generator so originals are not paraphrased into duplicates. */
export function materialSourcesWithoutOriginalBlocks(
  sources: readonly LearningSource[],
  originals: readonly {sources:readonly {block_id:string}[]}[],
):LearningSource[]{
  const originalBlocks=new Set(originals.flatMap(original=>original.sources.map(source=>source.block_id)));
  return sources.filter(source=>!originalBlocks.has(source.blockId));
}

/**
 * Chunk 的 grounding/AI 阅读代表 source：
 *  - 若 Chunk 只由单个 block 构成，且 chunk.text 是该 block 文本的连续子串（超大块被切分时成立），
 *    则用 chunk.text 作为 sourceQuote——仍是该 block 的子串（可 grounding），且各切分 Chunk 内容互不相同。
 *  - 否则（跨块 Chunk）取 Chunk 内 sourceQuote 最长的单个 block 全文（天然是自身子串，可 grounding）。
 *
 * 导出给 preparation 的候选池补偿批次使用（设计 §8：批次不足额时从未入选的次高 QVS Chunk 补选）。
 */
export function representativeSourceForBlocks(
  blockIds: readonly string[],
  chunkText: string,
  byBlockId: Map<string, LearningSource>,
): LearningSource | undefined {
  const blocks: LearningSource[] = [];
  for (const blockId of blockIds) {
    const source = byBlockId.get(blockId);
    if (source) blocks.push(source);
  }
  if (!blocks.length) return undefined;
  if (blocks.length === 1 && blocks[0].sourceQuote.includes(chunkText) && chunkText.trim()) {
    return { ...blocks[0], sourceQuote: chunkText };
  }
  let best = blocks[0];
  for (const source of blocks) if (source.sourceQuote.length > best.sourceQuote.length) best = source;
  return best;
}

/** 把打分后的 Chunk 序列化成 store_document_chunks_v1 需要的 jsonb 记录。 */
export function toChunkRecords(chunks: readonly ScoredSemanticChunk[]): Array<Record<string, unknown>> {
  return chunks.map((chunk, ordinal) => ({
    chunkId: chunk.chunkId,
    ordinal,
    chapterIndex: chunk.chapterIndex,
    chapterPath:chunk.chapterPath??[],
    fragments:chunk.fragments??[],
    ...(chunk.chapterLabel ? { chapterLabel: chunk.chapterLabel } : {}),
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    blockIds: chunk.blockIds,
    text: chunk.text,
    charCount: chunk.charCount,
    effectiveCharacters: chunk.effectiveCharacters,
    boilerplateRatio: Number(chunk.boilerplateRatio.toFixed(4)),
    hasHeading: chunk.hasHeading,
    hasTable: chunk.hasTable,
    hasFormula: chunk.hasFormula,
    hasList: chunk.hasList,
    ...(chunk.headingLevel !== undefined ? { headingLevel: chunk.headingLevel } : {}),
    ocrConfidenceMin: Number(chunk.ocrConfidenceMin.toFixed(4)),
    isChapterStart: chunk.isChapterStart,
    qvs: Number(chunk.qvs.toFixed(4)),
    qvsVersion: QVS_VERSION,
  }));
}

/** 引擎驱动的出题资料批次规划。 */
export function buildMaterialBatches(sources: readonly LearningSource[], options: MaterialBatchOptions): MaterialBatchPlan {
  const strategy = resolveGenerationStrategy(options.strategy);
  const empty: MaterialBatchPlan = {
    reserveBatches: [],maxAttempts:0,seed:options.seed??0,
    strategy,
    targetQuestions: 0,
    customCount: false,
    ecu: 0,
    candidateChunks: 0,
    qvsVersion: QVS_VERSION,
    scoredChunks: [],
    batches: [],
  };
  if (!sources.length) return empty;

  const generationSources = sources.filter(source=>!isImageEvidence(source)).map(({markdown, ...source}) => {
    delete source.tableStructure;
    return {...source,
    ...(source.blockType === "table" && markdown?.trim() ? {sourceQuote: markdown, sourceRepresentation: "markdown" as const} : {}),
  };});
  const chunkInputs: ChunkBlockInput[] = generationSources.map((source, index) => ({
    blockId: source.blockId,
    pageNumber: source.pageNumber,
    readingOrder: source.readingOrder ?? index,
    text: source.sourceQuote,
    ...(source.blockType ? { blockType: source.blockType } : {}),
    confidence: source.confidence ?? 1,
    // Timed transcript IR uses zero for unmeasured ASR confidence, not a measured OCR failure.
    confidenceMeasured: !(source.confidence === 0 && source.sourceStartMs != null && source.sourceEndMs != null),
    ...(source.headingLevel!==undefined?{headingLevel:source.headingLevel}:{}),
    ...(source.formulaLatex?{formulaLatex:source.formulaLatex}:{}),
  }));
  const chunks = buildChunks(chunkInputs, { documentVersionId: options.documentVersionId });
  if (!chunks.length) return empty;

  const plan = planMaterialGeneration(chunks, { strategy, usedItems:options.usedItems, firstBatchSize:options.firstBatchSize, ...(options.customCount !== undefined ? { customCount: options.customCount } : {}), seed: options.seed ?? 0 });
  const byBlockId = new Map<string, LearningSource>();
  for (const source of generationSources) if (!byBlockId.has(source.blockId)) byBlockId.set(source.blockId, source);

  const convert = (batch: typeof plan.batches[number]):MaterialBatch => {
    const fragments=new Map<string,LearningSource>();
    for (const [ordinal,chunk] of batch.chunks.entries()) {
      const focus=chunk.hasTable&&process.env.SUSHUA_TABLE_TASK_FOCUS==='enabled'?tableTaskFocus(chunk.text,chunk.angle!):undefined;
      const task={id:chunk.generationItemId!,chunkId:chunk.chunkId,angle:chunk.angle!,ordinal,...(focus?{focus}:{})};
      for(const span of coalesceGenerationRanges(chunk.fragments??[])) {
        const source=byBlockId.get(span.blockId);
        if(!source)throw Error('generation_fragment_missing');
        const text=source.sourceQuote.slice(span.start,span.end);
        const key=`${chunk.chunkId}:${span.blockId}:${span.start}:${span.end}`;
        const existing=fragments.get(key);
        if(existing){if(!existing.generationItems!.some(x=>x.id===task.id))existing.generationItems!.push(task);}
        else fragments.set(key,{...source,sourceQuote:text,chunkId:chunk.chunkId,generationItems:[task],...(chunk.chapterLabel?{chapter:chunk.chapterLabel}:{})});
      }
    }
    return {ordinal:batch.ordinal,title:batch.chunks[0]?.chapterLabel??'资料练习',count:batch.chunkCount,sources:[...fragments.values()]};
  };
  const batches=plan.batches.map(convert);
  const reserveBatches=plan.reserveBatches.map(convert);

  return {
    reserveBatches,maxAttempts:plan.maxAttempts,seed:plan.seed,
    strategy,
    targetQuestions: plan.targetQuestions,
    customCount: plan.customCount,
    ecu: plan.ecu.ecu,
    candidateChunks: plan.quantity.candidateChunks,
    qvsVersion: plan.qvsVersion,
    scoredChunks: plan.scoredChunks,
    batches,
  };
}
