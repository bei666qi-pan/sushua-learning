import type { DocumentParseResult, DocumentParseTarget } from "./document-parse";

export class DocumentParseError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.name = "DocumentParseError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type DocumentParseProgress = {
  phase: "first_useful" | "window" | "ocr_recovery";
  percent: number;
  pageCount: number;
  blockCount: number;
  preview?: DocumentParseResult;
  /** Only local native conversion may be safely repeated after a preview. */
  previewRecovery?: "native-only";
  /** Frozen local state for polling an already submitted OCR task. */
  ocrRecovery?: {key:string;sha256:string};
};

export type DocumentParser = {
  parse(
    target: DocumentParseTarget,
    signal: AbortSignal,
    onProgress?: (progress: DocumentParseProgress) => void | Promise<void>,
  ): Promise<DocumentParseResult>;
};
