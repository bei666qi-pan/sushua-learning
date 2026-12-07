import { createHash } from "node:crypto";
import { createAiControlStore } from "@/features/ai/ai-control";
import type { SourceObjectReader } from "@/features/security/file-scan-handler";
import { validateObjectRef, type ObjectRef } from "@/features/storage/storage";
import { DocumentParseError, type DocumentParser } from "../document-parser";
import type { DocumentParseResult, DocumentParseTarget } from "../document-parse";
import type { DocumentParseLedger } from "../parse-ledger";
import { mapLedgerError } from "../parse-ledger";
import { createBaiduOcrClient, type BaiduOcrClientConfig, type BaiduOcrInputKind } from "./baidu-client";
import { mapBaiduOcrToDocumentIr, BAIDU_OCR_IR_SCHEMA, BAIDU_OCR_PARSER_NAME, type BaiduOcrMappedDocument } from "./baidu-ir-mapper";
import { studyFileLimit } from "../../uploads/file-policy";

export const OCR_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/tiff",
]);

export function createBaiduOcrDocumentParser(input: {
  client: BaiduOcrClientConfig;
  reader: SourceObjectReader;
  writer: { write(ref: ObjectRef, body: Buffer, signal: AbortSignal): Promise<void>; writeEvidence(ref: ObjectRef, body: Buffer, signal: AbortSignal): Promise<void> };
  ledger: (target: DocumentParseTarget) => DocumentParseLedger;
  maxPages: number;
  parseEnabled?: () => boolean;
}): DocumentParser {
  const client = createBaiduOcrClient(input.client);
  const parseEnabled = input.parseEnabled ?? (() => {
    const { config } = createAiControlStore().read();
    return config.enabled && config.features["document.parse"]?.enabled !== false;
  });
  return {
    async parse(target, signal) {
      let reservationId: string | undefined;
      const ledger = input.ledger(target);
      try {
        signal.throwIfAborted();
        if (!parseEnabled()) throw new DocumentParseError("parse_disabled", false);
        if (!OCR_MIME_TYPES.has(target.mimeType)) throw new DocumentParseError("document_format_unsupported", false);
        const kind = inputKind(target.mimeType);
        if (!kind) throw new DocumentParseError("document_format_unsupported", false);
        const prefix = `tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
        validateObjectRef({ key: target.sourceObjectKey });
        if (!target.sourceObjectKey.startsWith(prefix)
          || !Number.isSafeInteger(target.sizeBytes)
          || target.sizeBytes < 1
          || target.sizeBytes > studyFileLimit(target.mimeType)) {
          throw new DocumentParseError("ocr_file_rejected", false);
        }
        const content = await readExact(input.reader, target, signal);
        // The selective parser supplies one isolated PDF page per call.
        reservationId = await ledger.reserve({ estimatedPages:1 });
        const parsed = await client.parse(content, signal, { kind, pageNumber:1 });
        const rawBody = Buffer.from(JSON.stringify({
          log_id: parsed.logId,
          words_result: parsed.words,
          pdf_file_size: parsed.pagesRecognized,
        }));
        const rawSha = createHash("sha256").update(rawBody).digest("hex");
        const rawObjectKey = `${prefix}baidu-ocr/${rawSha}.json`;
        const ir = mapBaiduOcrToDocumentIr({ target, parsed, rawObjectKey });
        const irBody = Buffer.from(JSON.stringify(ir));
        const irSha256 = createHash("sha256").update(irBody).digest("hex");
        const irObjectKey = `${prefix}ir/${irSha256}.json`;
        await Promise.all([
          input.writer.writeEvidence({ key: rawObjectKey }, rawBody, signal),
          input.writer.write({ key: irObjectKey }, irBody, signal),
        ]);
        const settled = await ledger.settle({
          reservationId,
          pages: ir.document.routing.billedPages,
          requestId: ir.document.routing.requestId,
          engineVersion: ir.document.parser.version,
          durationMs: ir.document.routing.durationMs,
          parseMode: ir.document.routing.parseMode,
        });
        console.log(JSON.stringify({
          event: "baidu_ocr.parse",
          provider: "baidu-ocr",
          pages: settled.billedPages,
          duration_ms: ir.document.routing.durationMs,
          request_id: ir.document.routing.requestId,
          cost: settled.cost,
          lines: ir.document.pages.reduce((sum, page) => sum + page.blocks.length, 0),
        }));
        return resultOf(ir, irObjectKey, irSha256);
      } catch (error) {
        if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
        const parsed = error instanceof DocumentParseError
          ? error
          : toParseError(mapLedgerError(error));
        if (reservationId) {
          try {
            if (parsed.retryable) await ledger.markUnknown(reservationId, parsed.code);
            else await ledger.fail(reservationId, parsed.code);
          } catch {
            /* settlement failure must not hide the parse error */
          }
        }
        console.log(JSON.stringify({
          event: "baidu_ocr.parse",
          provider: "baidu-ocr",
          error_code: parsed.code,
        }));
        throw parsed;
      }
    },
  };
}

function inputKind(mimeType: string): BaiduOcrInputKind | undefined {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.startsWith("image/")) return "image";
  return undefined;
}

function toParseError(error: unknown): DocumentParseError {
  if (error instanceof DocumentParseError) return error;
  const wrapped = new DocumentParseError("ocr_unavailable", true);
  if (error instanceof Error && error.message && error.message !== "ocr_unavailable") {
    wrapped.message = error.message;
  }
  return wrapped;
}

function resultOf(ir: BaiduOcrMappedDocument, irObjectKey: string, irSha256: string): DocumentParseResult {
  return {
    irObjectKey,
    irSha256,
    parser: BAIDU_OCR_PARSER_NAME,
    parserVersion: ir.document.parser.version,
    pageCount: ir.document.pages.length,
    irSchemaVersion: BAIDU_OCR_IR_SCHEMA,
  };
}

async function readExact(reader: SourceObjectReader, target: DocumentParseTarget, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of await reader.read({ key: target.sourceObjectKey }, signal)) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > target.sizeBytes) throw new DocumentParseError("ocr_file_rejected", false);
    chunks.push(Buffer.from(chunk));
  }
  const content = Buffer.concat(chunks);
  if (size !== target.sizeBytes || createHash("sha256").update(content).digest("hex") !== target.sourceSha256) {
    throw new DocumentParseError("ocr_file_rejected", false);
  }
  return content;
}
