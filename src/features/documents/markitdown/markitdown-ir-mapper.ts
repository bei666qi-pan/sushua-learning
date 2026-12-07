import {
  blockSourceHash,
  buildDocumentIr,
  FULL_PAGE_BBOX,
  type DocumentIrBlock,
  type DocumentIrDocument,
  type DocumentIrPage,
  type DocumentIrTarget,
} from "../document-ir";
import { groupAdjacentExamBlocks, isExamQuestionBlock, isStandaloneFormula, splitExamText } from "../document-ir-exam";
import { DocumentParseError } from "../document-parser";

export const MARKITDOWN_PARSER_NAME = "markitdown";

export type MarkItDownMappedPage = {
  pageNumber: number;
  markdown: string;
};

export function mapMarkItDownToDocumentIr(input: {
  target: DocumentIrTarget;
  parserVersion: string;
  pages: MarkItDownMappedPage[];
  rawObjectKey: string;
  durationMs: number;
}): DocumentIrDocument {
  const parserVersion = sanitizeVersion(input.parserVersion);
  const pages = input.pages.map((page) => mapPage(page, input.target.sourceSha256, parserVersion, input.target.mimeType !== "application/pdf"));
  if (!pages.length) throw new DocumentParseError("markitdown_output_invalid", false);
  return buildDocumentIr({
    target: input.target,
    parserName: MARKITDOWN_PARSER_NAME,
    parserVersion,
    routing: {
      provider: "markitdown",
      parseMode: "fast",
      path: "markitdown_fast",
      requestId: "local",
      engineVersion: parserVersion,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      pageMetrics: { pages: pages.length },
      rawObjectKey: input.rawObjectKey,
      billedPages: 0,
    },
    pages,
  });
}

function mapPage(page: MarkItDownMappedPage, sourceSha256: string, parserVersion: string, compactOfficeProse: boolean): DocumentIrPage {
  const chunks = splitBlocks(page.markdown);
  const blocks: DocumentIrBlock[] = [];
  let next = 1;
  for (const chunk of chunks) {
    const mapped = classifyChunk(chunk);
    if (!mapped) continue;
    const exam = mapped.blockType === "text" && isExamQuestionBlock(mapped.text)
      ? { ...mapped, blockType: "question_candidate" }
      : mapped;
    const parts = mapped.blockType === "text" ? splitExamText(mapped.text) : undefined;
    if (parts) {
      for (const part of parts) {
        blocks.push(blockOf(`block-${page.pageNumber}-${next}`, {
          ...mapped,
          blockType: "question_candidate",
          text: part,
          markdown: part,
        }, parserVersion, sourceSha256));
        next += 1;
      }
    } else {
      blocks.push(blockOf(`block-${page.pageNumber}-${next}`, exam, parserVersion, sourceSha256));
      next += 1;
    }
  }
  const grouped = groupAdjacentExamBlocks(blocks, parserVersion, sourceSha256) as DocumentIrBlock[];
  const compacted = compactOfficeProse ? compactProse(grouped, parserVersion, sourceSha256) : grouped;
  const kept = compacted.length
    ? compacted
    : [blockOf(`block-${page.pageNumber}-1`, { blockType: "text", text: " ", markdown: " " }, parserVersion, sourceSha256)];
  return {
    pageNumber: page.pageNumber,
    width: 1,
    height: 1,
    blocks: kept,
  };
}

const MAX_COMPACT_PROSE_CHARS=4000;
function compactProse(blocks:DocumentIrBlock[],parserVersion:string,sourceSha256:string){
 const result:DocumentIrBlock[]=[];let pending:DocumentIrBlock|undefined;
 const flush=()=>{if(pending)result.push(pending);pending=undefined;};
 for(const block of blocks){
  if(!['text','list'].includes(block.blockType)){flush();result.push(block);continue;}
  if(!pending){pending=block;continue;}
  const text=`${pending.text??''}\n\n${block.text??''}`,markdown=`${pending.markdown??pending.text??''}\n\n${block.markdown??block.text??''}`;
  if(text.length>MAX_COMPACT_PROSE_CHARS){flush();pending=block;continue;}
  pending=blockOf(pending.blockId,{blockType:'text',text,markdown},parserVersion,sourceSha256);
 }
 flush();return result;
}

const STEM_LIKE = /(?:^|\n)\s*(?:\d{1,3}[\.、．)]|[（(]\d{1,3}[）)])\s+\S/;

function splitBlocks(markdown: string) {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  return normalized.split(/\n{2,}/).map((chunk) => chunk.trim()).filter(Boolean);
}

function classifyChunk(chunk: string) {
  const heading = chunk.match(/^(#{1,6})\s+(.+)$/s);
  if (heading) {
    const text = heading[2].trim() || " ";
    return { blockType: "heading", text, markdown: chunk, headingLevel: heading[1].length };
  }
  if (/^\s*\|.+\|\s*$/m.test(chunk) && /\|[\s:-]+\|/.test(chunk)) {
    return { blockType: "table", text: stripTable(chunk), markdown: chunk, tableStructure: { markdown: chunk } };
  }
  if (isStandaloneFormula(chunk.trim())) {
    return { blockType: "formula", text: chunk.trim(), markdown: chunk, formulaLatex: chunk.trim() };
  }
  if (
    /^\s*[-*+]\s+\S/m.test(chunk)
    && !/(?:^|\n)\s*[A-Ha-h][\.、．)]\s+\S/.test(chunk)
    && !STEM_LIKE.test(chunk)
  ) {
    return { blockType: "list", text: chunk, markdown: chunk };
  }
  if (/!\[[^\]]*]\([^)]+\)/.test(chunk) && significantLength(chunk) < 8) {
    return { blockType: "image", text: chunk.trim() || " ", markdown: chunk };
  }
  if (!chunk.trim()) return undefined;
  return { blockType: "text", text: chunk, markdown: chunk };
}

function blockOf(
  blockId: string,
  mapped: { blockType: string; text: string; markdown: string; headingLevel?: number; tableStructure?: Record<string, unknown>; formulaLatex?: string },
  parserVersion: string,
  sourceSha256: string,
): DocumentIrBlock {
  const bbox = [...FULL_PAGE_BBOX];
  return {
    blockId,
    blockType: mapped.blockType,
    text: mapped.text,
    markdown: mapped.markdown,
    bbox,
    readingOrder: 0,
    confidence: 0.8,
    sourceHash: blockSourceHash(parserVersion, mapped.text, bbox, sourceSha256),
    ...(mapped.headingLevel !== undefined ? { headingLevel: mapped.headingLevel } : {}),
    ...(mapped.tableStructure !== undefined ? { tableStructure: mapped.tableStructure } : {}),
    ...(mapped.formulaLatex !== undefined ? { formulaLatex: mapped.formulaLatex } : {}),
  };
}

function stripTable(markdown: string) {
  return markdown.replace(/\|/g, " ").replace(/[:\-]+/g, " ").replace(/\s+/g, " ").trim();
}

function significantLength(value: string) {
  return value.replace(/!\[[^\]]*]\([^)]+\)/g, "").replace(/\s+/g, "").length;
}

function sanitizeVersion(value: string) {
  if (/^[\x20-\x7e]{1,80}$/.test(value)) return value;
  return "unknown";
}
