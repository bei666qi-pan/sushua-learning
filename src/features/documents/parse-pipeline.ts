import {requireEnergyQuantity,allowEnergyQuantity} from '@/features/energy/server';
import {estimateParsePages} from './baidu-ocr/ocr-page-estimate';
import { createHash } from "node:crypto";
import { createAiControlStore } from "@/features/ai/ai-control";
import type { SourceObjectReader } from "@/features/security/file-scan-handler";
import type { ObjectRef } from "@/features/storage/storage";
import { validateObjectRef } from "@/features/storage/storage";
import type { DocumentParseResult, DocumentParseTarget } from "./document-parse";
import { DocumentParseError, type DocumentParser } from "./document-parser";
import {
  patchDocumentIrRouting,
  type DocumentIrDocument,
  type DocumentParsePath,
} from "./document-ir";
import { createMarkItDownClient, type MarkItDownClient, type MarkItDownPage, type MarkItDownStreamHandlers } from "./markitdown/markitdown-client";
import { mapMarkItDownToDocumentIr, MARKITDOWN_PARSER_NAME } from "./markitdown/markitdown-ir-mapper";
import { documentParseRoute } from "./parse-context";
import { countOfficeEmbeddedMedia, evaluateParseQuality, isUsefulParsePrefix, PARSE_QUALITY_GATE_VERSION } from "./parse-quality-gate";
import { MARKITDOWN_MIME_TYPES, OCR_DIRECT_MIME_TYPES, routeDocumentParse } from "./parse-router";
import { OCR_MIME_TYPES } from "./baidu-ocr/baidu-document-parser";

export type ParsePipelineWriter = {
  write(ref: ObjectRef, body: Buffer, signal: AbortSignal): Promise<void>;
  writeEvidence(ref: ObjectRef, body: Buffer, signal: AbortSignal): Promise<void>;
};

export function createDocumentParsePipeline(input: {
  reader: SourceObjectReader;
  writer: ParsePipelineWriter;
  ocrParser: DocumentParser;
  markitdown?: MarkItDownClient;
  parseEnabled?: () => boolean;
}): DocumentParser {
  const markitdown = input.markitdown ?? createMarkItDownClient();
  const parseEnabled = input.parseEnabled ?? (() => {
    const { config } = createAiControlStore().read();
    return config.enabled && config.features["document.parse"]?.enabled !== false;
  });
  return {
    async parse(target, signal, onProgress) {
      const started = Date.now();
      if (!parseEnabled()) throw new DocumentParseError("parse_disabled", false);
      if (OCR_DIRECT_MIME_TYPES.has(target.mimeType) || target.mimeType.startsWith("image/")) {
        const route = routeDocumentParse({ mimeType: target.mimeType, sizeBytes: target.sizeBytes });
        return documentParseRoute.run("ocr_direct", async () => (
          finish(await input.ocrParser.parse(target, signal, onProgress), "ocr_direct", route.reason, started)
        ));
      }
      if (!MARKITDOWN_MIME_TYPES.has(target.mimeType) && !OCR_MIME_TYPES.has(target.mimeType)) {
        throw new DocumentParseError("document_format_unsupported", false);
      }
      const content = await readExact(input.reader, target, signal);
      let probe: { pages: number; chars: number; kind?: "digital" | "scanned" | "unknown" } | undefined;
      if (target.mimeType === "application/pdf") {
        try {
          probe = await markitdown.probe(target.mimeType, content, signal);
        } catch (error) {
          if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
          if (error instanceof DocumentParseError && error.code === "document_parse_cancelled") throw error;
        }
      }
      let allowed=await allowEnergyQuantity(probe?.pages??estimateParsePages(target.mimeType,content)??10);
      const route = routeDocumentParse({ mimeType: target.mimeType, sizeBytes: target.sizeBytes, probe });
      if (route.engine === "ocr") {
        await requireEnergyQuantity(probe?.pages??estimateParsePages(target.mimeType,content)??10);
        return documentParseRoute.run("ocr_direct", async () => (
          finish(await input.ocrParser.parse(target, signal, onProgress), "ocr_direct", route.reason, started, probe)
        ));
      }
      let fallbackReason = "quality_gate_rejected";
      try {
        const streamed: MarkItDownPage[] = [];
        let parserVersion = "unknown";
        let converter = "markitdown";
        let previewSent = false;
        let firstUsefulMs: number | undefined;
        const prefixKey = `tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
        const emitPreview = async (pages: MarkItDownPage[]) => {
          if (previewSent || !isUsefulParsePrefix(pages)) return;
          const ir = mapMarkItDownToDocumentIr({
            target,
            parserVersion,
            pages,
            rawObjectKey: `${prefixKey}markitdown/preview.json`,
            durationMs: Date.now() - started,
          });
          const patched = patchDocumentIrRouting(ir, {
            qualityGate: { accepted: true, score: 1, failures: [] },
          });
          const preview = await persistIr(input.writer, target, patched, signal);
          firstUsefulMs = Date.now() - started;
          previewSent = true;
          await onProgress?.({
            phase: "first_useful",
            percent: Math.max(20, Math.min(80, Math.round(20 + 60 * preview.pageCount / Math.max(probe?.pages ?? preview.pageCount, preview.pageCount)))),
            pageCount: preview.pageCount,
            blockCount: patched.document.pages.reduce((sum, page) => sum + page.blocks.length, 0),
            preview,
            ...(target.mimeType !== "application/pdf" ? { previewRecovery: "native-only" as const } : {}),
          });
        };
        let converted = await convertDocument(markitdown, target.mimeType, content, signal, {
          onMeta(info) {
            parserVersion = info.version;
            converter = info.converter;
          },
          async onPage(page) {
            streamed.push(page);
            const prefix=contiguousParsePrefix(streamed);
            let chars=0;
            await emitPreview(probe?.pages?prefix.slice(0,allowed):prefix.filter(p=>{chars+=p.markdown.length;return chars<=allowed*1000;}));
          },
        });
        const quantity=probe?.pages??estimateParsePages(target.mimeType,content)??Math.ceil(converted.markdown.length/1000);
        allowed=await allowEnergyQuantity(quantity);
        if(allowed<quantity){
          let chars=0;
          const pages=probe?.pages?converted.pages.slice(0,allowed):converted.pages.filter(page=>{chars+=page.markdown.length;return chars<=allowed*1000;});
          if(!pages.length)throw new DocumentParseError('energy_insufficient',false);
          converted={...converted,pages,markdown:pages.map(p=>p.markdown).join('\n')};
        }
        parserVersion = converted.version || parserVersion;
        converter = converted.converter || converter;
        const gate = evaluateParseQuality({
          mimeType: target.mimeType,
          sizeBytes: target.sizeBytes,
          markdown: converted.markdown,
          pages: converted.pages,
          estimatedPages: converted.pages.length,
          embeddedMediaCount: countOfficeEmbeddedMedia(target.mimeType, content),
        });
        const evidence = Buffer.from(JSON.stringify({
          parser: MARKITDOWN_PARSER_NAME,
          version: converted.version,
          converter,
          gate: { version: PARSE_QUALITY_GATE_VERSION, ...gate },
          pages: converted.pages,
          first_page_ms: converted.firstPageMs,
          first_useful_ms: firstUsefulMs,
        }));
        const evidenceSha = createHash("sha256").update(evidence).digest("hex");
        const rawObjectKey = `${prefixKey}markitdown/${evidenceSha}.json`;
        await input.writer.writeEvidence({ key: rawObjectKey }, evidence, signal);
        logParse({
          path: gate.accepted ? "markitdown_fast" : "ocr_fallback",
          parser: MARKITDOWN_PARSER_NAME,
          duration_ms: Date.now() - started,
          first_page_ms: converted.firstPageMs,
          first_useful_ms: firstUsefulMs,
          total_ms: Date.now() - started,
          quality_gate: { accepted: gate.accepted, score: gate.score, failures: gate.failures },
          fallback_reason: gate.accepted ? undefined : gate.failures[0] ?? "quality_gate_rejected",
          probe,
        });
        if (gate.accepted) {
          const ir = mapMarkItDownToDocumentIr({
            target,
            parserVersion: converted.version,
            pages: converted.pages,
            rawObjectKey,
            durationMs: converted.durationMs,
          });
          const patched = patchDocumentIrRouting(ir, {
            qualityGate: { accepted: gate.accepted, score: gate.score, failures: gate.failures },
          });
          const result = await persistIr(input.writer, target, patched, signal);
          if (!previewSent) {
            await onProgress?.({
              phase: "first_useful",
              percent: 80,
              pageCount: result.pageCount,
              blockCount: patched.document.pages.reduce((sum, page) => sum + page.blocks.length, 0),
              preview: result,
              ...(target.mimeType !== "application/pdf" ? { previewRecovery: "native-only" as const } : {}),
            });
          }
          return result;
        }
        fallbackReason = gate.failures[0] ?? "quality_gate_rejected";
      } catch (error) {
          if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
        if (signal.aborted || (error instanceof DocumentParseError && error.code === "document_parse_cancelled")) {
          throw new DocumentParseError("document_parse_cancelled", false);
        }
        fallbackReason = error instanceof DocumentParseError ? error.code : "markitdown_unavailable";
        logParse({
          path: "ocr_fallback",
          parser: MARKITDOWN_PARSER_NAME,
          duration_ms: Date.now() - started,
          fallback_reason: fallbackReason,
          probe,
        });
      }
      if (target.mimeType !== "application/pdf") {
        throw new DocumentParseError("document_native_conversion_failed", false);
      }
      await requireEnergyQuantity(probe?.pages??estimateParsePages(target.mimeType,content)??10);
      try {
        return documentParseRoute.run("ocr_fallback", async () => (
          finish(await input.ocrParser.parse(target, signal, onProgress), "ocr_fallback", fallbackReason, started, probe)
        ));
      } catch (error) {
          if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
        if (error instanceof DocumentParseError) throw error;
        throw new DocumentParseError("document_service_unavailable", true);
      }
    },
  };
}

function contiguousParsePrefix(pages: MarkItDownPage[]): MarkItDownPage[] {
  const byNumber = new Map<number, MarkItDownPage>();
  for (const page of pages) {
    if (!byNumber.has(page.pageNumber)) byNumber.set(page.pageNumber, page);
  }
  const prefix: MarkItDownPage[] = [];
  for (let pageNumber = 1; byNumber.has(pageNumber); pageNumber += 1) {
    prefix.push(byNumber.get(pageNumber)!);
  }
  return prefix;
}

async function convertDocument(
  markitdown: MarkItDownClient,
  mimeType: string,
  content: Uint8Array,
  signal: AbortSignal,
  handlers: MarkItDownStreamHandlers,
) {
  if (typeof markitdown.convertStream === "function") {
    return markitdown.convertStream(mimeType, content, signal, handlers);
  }
  return markitdown.convert(mimeType, content, signal);
}

async function persistIr(
  writer: ParsePipelineWriter,
  target: DocumentParseTarget,
  ir: DocumentIrDocument,
  signal: AbortSignal,
): Promise<DocumentParseResult> {
  const prefix = `tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
  validateObjectRef({ key: target.sourceObjectKey });
  const body = Buffer.from(JSON.stringify(ir));
  const irSha256 = createHash("sha256").update(body).digest("hex");
  const irObjectKey = `${prefix}ir/${irSha256}.json`;
  await writer.write({ key: irObjectKey }, body, signal);
  return {
    irObjectKey,
    irSha256,
    parser: ir.document.parser.name,
    parserVersion: ir.document.parser.version,
    pageCount: ir.document.pages.length,
    irSchemaVersion: ir.schemaVersion,
  };
}

function finish(
  result: DocumentParseResult,
  path: DocumentParsePath,
  reason: string,
  started: number,
  probe?: { pages: number; chars: number },
) {
  logParse({
    path,
    parser: result.parser,
    duration_ms: Date.now() - started,
    fallback_reason: path === "markitdown_fast" ? undefined : reason,
    probe,
  });
  return result;
}

function logParse(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: "document.parse", ...fields }));
}

async function readExact(reader: SourceObjectReader, target: DocumentParseTarget, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  let size = 0;
  validateObjectRef({ key: target.sourceObjectKey });
  for await (const chunk of await reader.read({ key: target.sourceObjectKey }, signal)) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > target.sizeBytes) throw new DocumentParseError("invalid_document_content", false);
    chunks.push(Buffer.from(chunk));
  }
  const content = Buffer.concat(chunks);
  if (size !== target.sizeBytes || createHash("sha256").update(content).digest("hex") !== target.sourceSha256) {
    throw new DocumentParseError("invalid_document_content", false);
  }
  return content;
}
