import {
  blockSourceHash,
  buildDocumentIr,
  FULL_PAGE_BBOX,
  type DocumentIrBlock,
  type DocumentIrDocument,
  type DocumentIrPage,
  type DocumentIrTarget,
} from "../document-ir";
import { groupAdjacentExamBlocks } from "../document-ir-exam";
import { currentDocumentParsePath } from "../parse-context";
import { BAIDU_OCR_ENGINE_VERSION, BAIDU_OCR_PROVIDER, type BaiduOcrParseSuccess, type BaiduOcrWord } from "./baidu-client";

export const BAIDU_OCR_PARSER_NAME = "baidu-ocr-general-basic";
export const BAIDU_OCR_IR_SCHEMA = "sushua.document-ir.v1" as const;
export type BaiduOcrMappedDocument = DocumentIrDocument;

export type BaiduOcrMapInput = {
  target: DocumentIrTarget;
  parsed: BaiduOcrParseSuccess;
  rawObjectKey: string;
};

/**
 * 百度通用文字识别（标准版）不返回位置信息，也检测不到分页边界：
 * 识别结果按阅读顺序扁平返回，这里逐行建块并复用题干/选项合并逻辑。
 */
export function mapBaiduOcrToDocumentIr(input: BaiduOcrMapInput): BaiduOcrMappedDocument {
  const page = mapPage(input.parsed.words, input.target.sourceSha256);
  return buildDocumentIr({
    target: input.target,
    parserName: BAIDU_OCR_PARSER_NAME,
    parserVersion: BAIDU_OCR_ENGINE_VERSION,
    routing: {
      provider: BAIDU_OCR_PROVIDER,
      parseMode: "auto",
      path: currentDocumentParsePath("ocr_direct"),
      requestId: input.parsed.logId,
      engineVersion: BAIDU_OCR_ENGINE_VERSION,
      durationMs: Math.max(0, Math.round(input.parsed.duration)),
      pageMetrics: { lines: input.parsed.words.length, pagesRecognized: input.parsed.pagesRecognized },
      rawObjectKey: input.rawObjectKey,
      billedPages: Math.min(Math.max(1, input.parsed.pagesRecognized), 10000),
    },
    pages: [page],
  });
}

function mapPage(words: BaiduOcrWord[], sourceSha256: string): DocumentIrPage {
  const blocks: DocumentIrBlock[] = [];
  let nextBlock = 1;
  const bbox = [...FULL_PAGE_BBOX];
  for (const word of words) {
    const line = word.words.trim();
    if (!line) continue;
    nextBlock += 1;
    blocks.push({
      blockId: `block-${nextBlock}`,
      blockType: "text",
      text: line,
      markdown: line,
      bbox,
      readingOrder: 0,
      confidence: confidenceOf(word),
      sourceHash: blockSourceHash(BAIDU_OCR_ENGINE_VERSION, line, bbox, sourceSha256),
    });
  }
  const grouped = groupAdjacentExamBlocks(blocks, BAIDU_OCR_ENGINE_VERSION, sourceSha256) as DocumentIrBlock[];
  const kept = grouped.length
    ? grouped
    : [{
      blockId: "block-1",
      blockType: "text",
      text: " ",
      markdown: " ",
      bbox,
      readingOrder: 0,
      confidence: 0.9,
      sourceHash: blockSourceHash(BAIDU_OCR_ENGINE_VERSION, " ", bbox, sourceSha256),
    }];
  return {
    pageNumber: 1,
    width: 1,
    height: 1,
    blocks: kept.map((block, readingOrder) => ({ ...block, readingOrder })),
  };
}

function confidenceOf(word: BaiduOcrWord) {
  const average = word.probability?.average;
  return typeof average === "number" && Number.isFinite(average)
    ? Math.min(1, Math.max(0, average))
    : 0.9;
}
