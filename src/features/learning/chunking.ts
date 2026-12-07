/**
 * Chunk 化（设计 §4）：把统一 Document IR 的 blocks 聚合成「语义 Chunk」。
 *
 * Chunk 是 QVS 打分、Scheduler 调度、AI 阅读、source_chunk_id 的基本单位。
 * 硬约束：
 *  - 全部派生自 IR blocks，零 AI。
 *  - chunk.text 必须是可逐字引用的原文（多个 block 以 \n 连接，单块内容仍是连续子串），
 *    以满足下游 grounded 校验（引用需逐字命中）。
 *  - 表格 / 公式 / 列表尽量不跨 Chunk 拆散。
 */

import { createHash } from "node:crypto";

/** Chunk 尺寸参数（设计 §10 参数表）。 */
export const CHUNK_MIN_CHARS = 200;
export const CHUNK_TARGET_MIN = 800;
export const CHUNK_TARGET_MAX = 1200;
export const CHUNK_MAX_CHARS = 2000;
/** 出现在 >= 该数量不同页上的首/尾行视为页眉页脚样板。 */
const BOILERPLATE_MIN_PAGES = 3;

/** chunking 需要的最小 block 形状；可由 DocumentIrBlock 或 blocks 表行映射得到。 */
export type ChunkBlockInput = {
  sectionStart?: boolean;
  sourceOffset?:number;
  blockId: string;
  pageNumber: number;
  readingOrder: number;
  text: string;
  blockType?: string;
  headingLevel?: number;
  confidence?: number;
  confidenceMeasured?: boolean;
  formulaLatex?: string;
};

export type SemanticChunk = {
  chunkId: string;
  documentVersionId: string;
  chapterPath?:string[];
  chapterLabel?: string;
  chapterIndex: number;
  pageStart: number;
  pageEnd: number;
  fragments?: Array<{blockId:string;start:number;end:number}>;
  blockIds: string[];
  /** 逐字可引用的原文（block 文本以 \n 连接）。 */
  text: string;
  charCount: number;
  /** 去样板、去空白后的有效字符数。 */
  effectiveCharacters: number;
  /** 样板字符占比 0..1，供 QVS 惩罚项使用。 */
  boilerplateRatio: number;
  hasHeading: boolean;
  hasTable: boolean;
  hasFormula: boolean;
  hasList: boolean;
  headingLevel?: number;
  /** Chunk 内 block 最低置信度；无置信度信息时为 1。 */
  ocrConfidenceMin: number;
  measuredConfidenceMin?: number | null;
  /** 按非空白字符加权的 OCR 置信度缺口；零散噪声不能否决整段，持续低置信内容仍会受罚。 */
  measuredConfidenceDeficit?: number | null;
  /** 是否为某章的第一个 Chunk。 */
  isChapterStart: boolean;
};

export type ChunkOptions = {
  documentVersionId: string;
  targetMin?: number;
  maxChars?: number;
};

type Unit = {
  sectionStart: boolean;
  fragments: Array<{blockId:string;start:number;end:number}>;
  blockIds: string[];
  text: string;
  pageNumber: number;
  blockTypes: string[];
  headingLevels: number[];
  confidences: number[];
  measuredConfidenceSamples: Array<{ confidence: number; characters: number }>;
};

function normalize(block: ChunkBlockInput): string {
  return typeof block.text === "string" ? block.text : "";
}

/** 表格/公式/列表等结构性块不拆散，整体并入所在 Chunk。 */
function isAtomic(blockType: string | undefined): boolean {
  return blockType === "table" || blockType === "formula" || blockType === "list" || blockType === "image";
}

function nonSpaceLength(text: string): number {
  return text.replace(/\s/g, "").length;
}

/** 跨页重复的首/尾行判为样板（页眉/页脚/章节抬头），沿用 planner.ts 的思路。 */
function detectBoilerplate(blocks: readonly ChunkBlockInput[]): Set<string> {
  const pages = new Map<string, Set<number>>();
  for (const block of blocks) {
    const lines = normalize(block).split("\n").filter((line) => line.trim());
    for (const line of [lines[0], lines.at(-1)]) {
      if (!line) continue;
      const key = line.trim();
      if (!key || key.length > 100) continue;
      const set = pages.get(key) ?? new Set<number>();
      set.add(block.pageNumber);
      pages.set(key, set);
    }
  }
  return new Set([...pages].filter(([, set]) => set.size >= BOILERPLATE_MIN_PAGES).map(([line]) => line));
}

function effectiveChars(text: string, boilerplate: ReadonlySet<string>): number {
  if (!boilerplate.size) return nonSpaceLength(text);
  let count = 0;
  for (const line of text.split("\n")) {
    if (boilerplate.has(line.trim())) continue;
    count += nonSpaceLength(line);
  }
  return count;
}

function chunkId(documentVersionId: string, seq: number, blockIds: readonly string[], pageStart: number, pageEnd: number, text: string): string {
  return createHash("sha256").update(`${documentVersionId}|${seq}|${pageStart}-${pageEnd}|${blockIds.join(",")}|${text}`).digest("hex");
}

/** IR blocks → 语义 Chunk 列表（按阅读顺序）。 */
export function buildChunks(blocks: readonly ChunkBlockInput[], options: ChunkOptions): SemanticChunk[] {
  const targetMin = options.targetMin ?? CHUNK_TARGET_MIN;
  const ordered = [...blocks].flatMap(expandTextHeadings)
    .filter((block) => normalize(block).trim())
    .sort((a, b) => a.pageNumber - b.pageNumber || a.readingOrder - b.readingOrder || (a.blockId < b.blockId ? -1 : a.blockId > b.blockId ? 1 : 0));
  if (!ordered.length) return [];

  const boilerplate = detectBoilerplate(ordered);
  const headingLevels = ordered.map((b) => b.headingLevel).filter((n): n is number => typeof n === "number" && n > 0);
  const baseLevel = headingLevels.length ? Math.min(...headingLevels) : undefined;

  const maxChars = Math.max(1, Math.min(CHUNK_MAX_CHARS, options.maxChars ?? CHUNK_MAX_CHARS));
  const units: Unit[] = [];
  for (const block of ordered) {
    const text = normalize(block);
    const ranges: Array<Array<{start:number;end:number}>> = [];
    if (isAtomic(block.blockType) && text.length > maxChars) {
      // Split only at structural row/item boundaries. Repeated table headers retain exact provenance.
      if (!['table','list'].includes(block.blockType ?? '')) continue;
      const lines = [...text.matchAll(/[^\n]+(?:\n|$)/g)].map(m=>({start:m.index!,end:m.index!+m[0].length}));
      const header = block.blockType === 'table' && lines.length>2 && /\|?\s*:?-{3}/.test(text.slice(lines[1].start,lines[1].end)) ? lines.slice(0,2) : [];
      let group = [...header];
      for (const row of lines.slice(header.length)) {
        const size = [...group,row].reduce((n,r)=>n+r.end-r.start,0);
        if (size>maxChars && group.length>header.length) { ranges.push(group); group=[...header]; }
        if ([...group,row].reduce((n,r)=>n+r.end-r.start,0)>maxChars) continue;
        group.push(row);
      }
      if(group.length>header.length)ranges.push(group);
    } else {
      let start=0;
      while(start<text.length){
        let end=Math.min(text.length,start+Math.min(CHUNK_TARGET_MAX,maxChars));
        if(end<text.length){const boundary=text.lastIndexOf('\n',end-1);if(boundary>start+200)end=boundary+1;}
        ranges.push([{start,end}]);start=end;
      }
    }
    for (const spans of ranges) {
      const piece=spans.map(r=>text.slice(r.start,r.end)).join('');
      if(!piece.trim())continue;
      units.push({sectionStart:!!block.sectionStart&&spans[0].start===0,blockIds:[block.blockId],fragments:spans.map(r=>({blockId:block.blockId,start:r.start+(block.sourceOffset??0),end:r.end+(block.sourceOffset??0)})),text:piece,pageNumber:block.pageNumber,
        blockTypes:[block.blockType??'text'],headingLevels:typeof block.headingLevel==='number'?[block.headingLevel]:[],
        confidences:[block.confidence ?? 1], measuredConfidenceSamples: block.confidenceMeasured === false ? [] : [{confidence:block.confidence ?? 1,characters:nonSpaceLength(piece)}]});
    }
  }

  const chunks: SemanticChunk[] = [];
  let seq = 0;
  let chapterLabel: string | undefined;
  let chapterIndex = 0;
  const chapterPath:string[]=[];
  let chapterStarted = false; // 当前章是否已产出过 chunk（决定 isChapterStart）
  let current: Unit[] = [];

  const flush = () => {
    if (!current.length) return;
    const text = current.map((unit) => unit.text).join("\n");
    const blockIds = [...new Set(current.flatMap((unit) => unit.blockIds))];
    const pageNumbers = current.map((unit) => unit.pageNumber);
    const blockTypes = current.flatMap((unit) => unit.blockTypes);
    const headingLevelsInChunk = current.flatMap((unit) => unit.headingLevels);
    const confidences = current.flatMap((unit) => unit.confidences);
    const measuredConfidenceSamples = current.flatMap((unit) => unit.measuredConfidenceSamples);
    const measuredCharacters = measuredConfidenceSamples.reduce((sum, sample) => sum + sample.characters, 0);
    const totalNonSpace = nonSpaceLength(text);
    const effective = effectiveChars(text, boilerplate);
    chunks.push({
      chunkId: chunkId(options.documentVersionId, seq, blockIds, Math.min(...pageNumbers), Math.max(...pageNumbers), text),
      documentVersionId: options.documentVersionId,
      ...(chapterLabel ? { chapterLabel } : {}),
      chapterIndex,
      chapterPath:[...chapterPath],
      pageStart: Math.min(...pageNumbers),
      pageEnd: Math.max(...pageNumbers),
      blockIds,
      fragments: current.flatMap(unit=>unit.fragments),
      text,
      charCount: text.length,
      effectiveCharacters: effective,
      boilerplateRatio: totalNonSpace > 0 ? (totalNonSpace - effective) / totalNonSpace : 0,
      hasHeading: blockTypes.includes("heading"),
      hasTable: blockTypes.includes("table"),
      hasFormula: blockTypes.includes("formula"),
      hasList: blockTypes.includes("list"),
      ...(headingLevelsInChunk.length ? { headingLevel: Math.min(...headingLevelsInChunk) } : {}),
      ocrConfidenceMin: confidences.length ? Math.min(...confidences) : 1,
      measuredConfidenceMin: measuredConfidenceSamples.length ? Math.min(...measuredConfidenceSamples.map(sample=>sample.confidence)) : null,
      measuredConfidenceDeficit: measuredCharacters > 0
        ? measuredConfidenceSamples.reduce((sum,sample)=>sum+Math.max(0,0.7-sample.confidence)*sample.characters,0)/measuredCharacters
        : null,
      isChapterStart: !chapterStarted,
    });
    seq += 1;
    chapterStarted = true;
    current = [];
  };

  for (const unit of units) {
    if(unit.sectionStart)flush();
    // 章节边界：遇到「章级标题」先收尾当前 Chunk，再开新章。
    const headingLevel = unit.headingLevels[0];
    const isChapterBoundary =
      unit.blockTypes.includes("heading") && (baseLevel === undefined || (headingLevel ?? Number.MAX_SAFE_INTEGER) <= baseLevel);
    if(unit.blockTypes.includes('heading'))flush();
    if(unit.blockTypes.includes('heading')){const level=headingLevel??1;chapterPath.splice(level-1);chapterPath[level-1]=unit.text.trim();}
    if (isChapterBoundary) {
      flush();
      chapterIndex += 1;
      chapterStarted = false;
      const label = unit.text.trim();
      if (label && label.length <= 120) chapterLabel = label;
    } else if (unit.blockTypes.includes("heading")) {
      const label = unit.text.trim();
      if (label && label.length <= 120) chapterLabel = label;
    }
    if (!headingLevels.length) {
      const group=Math.min(7,Math.floor(8*(unit.pageNumber-ordered[0].pageNumber)/Math.max(1,ordered.at(-1)!.pageNumber-ordered[0].pageNumber+1)));
      if(group!==chapterIndex){flush();chapterIndex=group;chapterStarted=false;}
      chapterLabel=`内容区间 ${group+1}`;
    }
    if(current.length && current.reduce((n,u)=>n+u.text.length,0)+current.length+unit.text.length>maxChars)flush();
    current.push(unit);
    // 累积到目标下限即收尾，得到 [800, ~2000] 的 Chunk；超大原子块单独成 Chunk 亦允许。
    if (current.reduce((n, u) => n + effectiveChars(u.text, boilerplate), 0) >= targetMin) flush();
  }
  flush();
  return chunks;
}

/** Honor explicit sections and worked examples before applying size limits, keeping exact provenance. */
function expandTextHeadings(block:ChunkBlockInput):ChunkBlockInput[]{
 if(block.blockType==='heading'||isAtomic(block.blockType))return [block];
 const headings=/^(?:#{1,6}[ \t]+[^\n]{1,100}|第[0-9一二三四五六七八九十百零〇]+章[^\n]{0,100}|Chapter[ \t]+[0-9]+[^\n]{0,100})$/i;
 const example=/^[ \t]*(?:[【\[]?[ \t]*(?:例题?|习题|练习|案例)[ \t]*[0-9一二三四五六七八九十百零〇]+|(?:Example|Exercise|Problem|Case)[ \t]+\d+)(?=[\s:：.、\]】求设证明计算]|$)/i;
 const boundaries:Array<{start:number;end:number;heading:boolean}>=[];
 let fence:string|undefined;
 for(const line of block.text.matchAll(/[^\n]+(?:\n|$)|\n/g)){
  const text=line[0].replace(/\r?\n$/,'');
  const marker=text.trim().match(/^(`{3,}|~{3,})|^(\$\$|\\\[|\\\])\s*$/);
  if(marker){const kind=marker[1]?.startsWith('`')?'`':marker[1]?.startsWith('~')?'~':'math';fence=fence===kind?undefined:fence??kind;continue;}
  if(fence)continue;
  const heading=headings.test(text);
  if(heading||example.test(text))boundaries.push({start:line.index!,end:line.index!+text.length,heading});
 }
 if(!boundaries.length)return [block];
 const result:ChunkBlockInput[]=[];let offset=0;
 const emit=(start:number,end:number,heading=false,sectionStart=false)=>{if(end<=start)return;result.push({...block,sourceOffset:(block.sourceOffset??0)+start,text:block.text.slice(start,end),readingOrder:block.readingOrder+(start/Math.max(1,block.text.length))*.5,sectionStart,...(heading?{blockType:'heading',headingLevel:block.text.slice(start,end).match(/^#+/)?.[0].length??1}:{})});};
 for(let i=0;i<boundaries.length;i++){
  const b=boundaries[i];emit(offset,b.start);
  const end=b.heading?b.end:boundaries[i+1]?.start??block.text.length;
  emit(b.start,end,b.heading,!b.heading);offset=end;
 }
 emit(offset,block.text.length);return result;
}
