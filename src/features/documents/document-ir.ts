import { createHash } from "node:crypto";

export const DOCUMENT_IR_SCHEMA = "sushua.document-ir.v1" as const;
export const FULL_PAGE_BBOX = [0, 0, 1, 1] as const;

export type DocumentIrBlock = {
  blockId: string;
  blockType: string;
  text?: string;
  markdown?: string;
  bbox: number[];
  readingOrder: number;
  confidence: number;
  sourceHash: string;
  headingLevel?: number;
  tableStructure?: Record<string, unknown>;
  formulaLatex?: string;
  imageObjectKey?:string;
};

export type DocumentIrPage = {
  pageNumber: number;
  width: number;
  height: number;
  blocks: DocumentIrBlock[];
};

export type DocumentParsePath = "markitdown_fast" | "ocr_direct" | "ocr_fallback";

export type DocumentParseRouting = {
  provider: "markitdown" | "baidu-ocr";
  parseMode: "fast" | "auto";
  path: DocumentParsePath;
  requestId: string;
  engineVersion: string;
  durationMs: number;
  pageMetrics: unknown;
  rawObjectKey: string;
  billedPages: number;
  fallbackReason?: string;
  qualityGate?: {
    accepted: boolean;
    score: number;
    failures: string[];
  };
};

export type DocumentIrTarget = {
  documentId: string;
  workspaceId: string;
  documentVersionId: string;
  sourceAssetId: string;
  sourceObjectKey: string;
  sourceSha256: string;
  sizeBytes: number;
  mimeType: string;
  parseConfig: Record<string, unknown>;
};

export type DocumentIrDocument = {
  schemaVersion: typeof DOCUMENT_IR_SCHEMA;
  document: {
    id: string;
    workspaceId: string;
    documentVersionId: string;
    source: {
      assetId: string;
      objectKey: string;
      sha256: string;
      sizeBytes: number;
      mimeType: string;
    };
    parseConfig: Record<string, unknown>;
    parser: { name: string; version: string };
    routing: DocumentParseRouting;
    pages: DocumentIrPage[];
  };
};

export function blockSourceHash(
  parserVersion: string,
  text: string,
  bbox: number[],
  sourceSha256: string,
) {
  return createHash("sha256")
    .update(`${parserVersion}\n${text}\n${bbox.join(",")}\n${sourceSha256}`)
    .digest("hex");
}

export function withReadingOrder(pages: DocumentIrPage[]): DocumentIrPage[] {
  return pages.map((page, index) => ({
    ...page,
    pageNumber: index + 1,
    blocks: page.blocks.map((block, readingOrder): DocumentIrBlock => ({ ...block, readingOrder })),
  }));
}

export function buildDocumentIr(input: {
  target: DocumentIrTarget;
  parserName: string;
  parserVersion: string;
  routing: DocumentParseRouting;
  pages: DocumentIrPage[];
}): DocumentIrDocument {
  return {
    schemaVersion: DOCUMENT_IR_SCHEMA,
    document: {
      id: input.target.documentId,
      workspaceId: input.target.workspaceId,
      documentVersionId: input.target.documentVersionId,
      source: {
        assetId: input.target.sourceAssetId,
        objectKey: input.target.sourceObjectKey,
        sha256: input.target.sourceSha256,
        sizeBytes: input.target.sizeBytes,
        mimeType: input.target.mimeType,
      },
      parseConfig: input.target.parseConfig,
      parser: { name: input.parserName, version: input.parserVersion },
      routing: input.routing,
      pages: withReadingOrder(input.pages),
    },
  };
}

export function patchDocumentIrRouting(
  ir: DocumentIrDocument,
  patch: Partial<DocumentParseRouting>,
): DocumentIrDocument {
  return {
    ...ir,
    document: {
      ...ir.document,
      routing: { ...ir.document.routing, ...patch },
    },
  };
}
