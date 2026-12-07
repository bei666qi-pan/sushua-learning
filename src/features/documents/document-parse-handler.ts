import {assertEnergyComplete} from '@/features/energy/server';
import {measureLatency,recordLatency} from '../observability/latency-trace';
import { isAudioMedia, isPlainTextMedia } from '../uploads/file-policy';
import type { JobHandler } from "@/features/jobs/bullmq-job-worker";
import { JobExecutionError } from "@/features/jobs/bullmq-job-worker";
import { DocumentParseError, type DocumentParser } from "./document-parser";
import type { DocumentParseResult, DocumentParseTarget } from "./document-parse";
import type { DocumentIrIndexingModule } from "./document-ir-indexer";
import { MARKITDOWN_MIME_TYPES } from "./parse-router";

type DocumentParses = {
  start(jobId: string, expectedAttempt: number): Promise<DocumentParseTarget>;
  succeed(jobId: string, expectedAttempt: number, result: DocumentParseResult): Promise<{ status: "ready" | "failed"; replayed: boolean }>;
  fail(jobId: string, expectedAttempt: number, errorCode: string): Promise<{ status: "ready" | "failed"; replayed: boolean }>;
};

export function createDocumentParseHandler(input: {
  parses: DocumentParses;
  parser: DocumentParser;
  resumeNativeParser?: DocumentParser;
  resumeOcrParser?: DocumentParser;
  plainTextParser?: DocumentParser;
  audioParser?: DocumentParser;
  indexer: Pick<DocumentIrIndexingModule, "index">;
  onIndexedPreview?: (input: { target: DocumentParseTarget; result: DocumentParseResult }) => void | Promise<void>;
}): JobHandler {
  return async ({ job, signal, reportProgress }) => {
    const target = await input.parses.start(job.id, job.attempt);
    if (target.jobId !== job.id
      || target.workspaceId !== job.workspaceId
      || target.documentVersionId !== job.resourceId) {
      throw new JobExecutionError("parse_target_mismatch", { retryable: false });
    }
    if (target.parseStatus === "ready") {
      if (!target.result) throw new JobExecutionError("parse_result_missing", { retryable: false });
      return { checkpoint: checkpoint(target, target.result) };
    }

    await reportProgress({ phase: "document_parse", percent: 10, messageCode: "parse_target_verified" });
    const started = Date.now();
    let result: DocumentParseResult;
    let indexedPreview: DocumentParseResult | undefined;
    let ocrRecovery:{key:string;sha256:string}|undefined;
    try {
      const saved=job.checkpoint;
      const previewCheckpoint=!!saved&&saved.parseStatus!=='ready'&&(saved.parseStatus==='parsing'||!!saved.irObjectKey);
      const resumeNative=previewCheckpoint&&saved?.documentVersionId===target.documentVersionId&&saved?.previewRecovery==='native-only'&&target.mimeType!=='application/pdf'&&MARKITDOWN_MIME_TYPES.has(target.mimeType)&&!!input.resumeNativeParser;
      const resumeOcr=previewCheckpoint&&saved?.documentVersionId===target.documentVersionId&&saved?.previewRecovery==='ocr-pending'&&validOcrRecovery(saved.ocrRecovery,target)&&!!input.resumeOcrParser;
      if(previewCheckpoint&&!resumeNative&&!resumeOcr)throw new DocumentParseError('document_parse_recovery_unconfirmed',false);
      if(saved?.parseStatus==='ready'&&saved.irObjectKey&&saved.irSha256&&saved.documentVersionId===target.documentVersionId){result={irObjectKey:String(saved.irObjectKey),irSha256:String(saved.irSha256),parser:String(saved.parser),parserVersion:String(saved.parserVersion),pageCount:Number(saved.pageCount),irSchemaVersion:'sushua.document-ir.v1'};}
      else if (isAudioMedia(target.mimeType)) {
        if (!input.audioParser) throw new DocumentParseError('audio_parser_unavailable',false);
        result = await measureLatency('parse.transcription',()=>input.audioParser!.parse(target,signal));
      } else if (isPlainTextMedia(target.mimeType)) {
        if (!input.plainTextParser) throw new DocumentParseError("plain_text_parser_unavailable", false);
        result = await measureLatency('parse.native_text',()=>input.plainTextParser!.parse(target,signal));
      } else {
        const parseTarget=resumeOcr?{...target,parseConfig:{...target.parseConfig,__ocrRecovery:saved!.ocrRecovery}}:target;
        result = await (resumeOcr?input.resumeOcrParser!:resumeNative?input.resumeNativeParser!:input.parser).parse(parseTarget, signal, async (progress) => {
          if(progress.phase==='ocr_recovery'){if(validOcrRecovery(progress.ocrRecovery,target))ocrRecovery=progress.ocrRecovery;return;}
          if (progress.phase !== "first_useful") return;
          await reportProgress(
            { phase: "document_parse", percent: progress.percent, current: progress.pageCount, messageCode: "parse_first_useful" },
            {
              parseStatus: "parsing",
              documentVersionId: target.documentVersionId,
              firstUsefulPages: progress.pageCount,
              ...(progress.previewRecovery ? { previewRecovery: progress.previewRecovery } : {}),
              ...(progress.preview ? {
                irObjectKey: progress.preview.irObjectKey,
                irSha256: progress.preview.irSha256,
                parser: progress.preview.parser,
                parserVersion: progress.preview.parserVersion,
                pageCount: progress.preview.pageCount,
              } : {}),
            },
          );
          if (!progress.preview) return;
          try {
            await measureLatency('parse.preview_index',()=>input.indexer.index({ target, expectedAttempt: job.attempt, result: progress.preview!, signal }));
            indexedPreview=progress.preview;
          } catch {
            /* preview index is best-effort; final index remains authoritative */
            return;
          }
          try {
            await input.onIndexedPreview?.({ target, result: progress.preview });
            console.log(JSON.stringify({
              event: "document.parse.preview",
              first_question_dispatch_ms: Date.now() - started,
              pageCount: progress.preview.pageCount,
            }));
          } catch {
            /* generation dispatch is best-effort; parse continues */
          }
        });
      }
    } catch (error) {
      if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
      const serviceError = error instanceof DocumentParseError
        ? error
        : new DocumentParseError("document_service_unavailable", true);
      if(serviceError.code==='enhanced_ocr_pending') {
        if(ocrRecovery)await reportProgress({phase:'document_parse',percent:20,messageCode:'enhanced_ocr_pending'},{parseStatus:'parsing',documentVersionId:target.documentVersionId,previewRecovery:'ocr-pending',ocrRecovery});
        return {defer:{delayMs:10000,messageCode:'enhanced_ocr_pending'}};
      }
      return fail(serviceError.code, serviceError.retryable);
    }
    recordLatency('parse.processing',{durationMs:Date.now()-started});
    await reportProgress({ phase: "document_parse", percent: 90, messageCode: "parse_result_received" },checkpoint(target,result));
    try {
      if(!indexedPreview||indexedPreview.irSha256!==result.irSha256||indexedPreview.irObjectKey!==result.irObjectKey||indexedPreview.parser!==result.parser||indexedPreview.parserVersion!==result.parserVersion||indexedPreview.pageCount!==result.pageCount||indexedPreview.irSchemaVersion!==result.irSchemaVersion)
        await measureLatency('parse.index',()=>input.indexer.index({ target, expectedAttempt: job.attempt, result, signal }));
    } catch (error) {
      if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
      const indexError = documentIrIndexError(error);
      return fail(indexError.code, indexError.retryable);
    }
    try {
      await measureLatency('parse.freeze',()=>input.parses.succeed(job.id, job.attempt, result));
    } catch {
      return fail("parse_persistence_failed", true);
    }
    assertEnergyComplete();
    await reportProgress(
      { phase: "document_parse", percent: 100, messageCode: "parse_ready" },
      checkpoint(target, result),
    );
    return { checkpoint: checkpoint(target, result) };

    async function fail(code: string, retryable: boolean): Promise<never> {
      if (!retryable || (job.failureCount ?? job.attempt-1)+1 >= job.maxAttempts) {
        await input.parses.fail(job.id, job.attempt, code);
      }
      throw new JobExecutionError(code, { retryable });
    }
  };
}

function validOcrRecovery(value:unknown,target:DocumentParseTarget):value is {key:string;sha256:string}{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const {key,sha256}=value as {key?:unknown;sha256?:unknown};
 return typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)&&key===`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/ocr-recovery/${sha256}.json`;
}

function documentIrIndexError(error: unknown): { code: string; retryable: boolean } {
  if (typeof error === "object" && error !== null
    && "code" in error && "retryable" in error
    && typeof error.code === "string" && /^document_ir_[a-z0-9_]+$/.test(error.code)
    && typeof error.retryable === "boolean") {
    return { code: error.code, retryable: error.retryable };
  }
  return { code: "document_ir_index_failed", retryable: false };
}

function checkpoint(target: DocumentParseTarget, result: DocumentParseResult) {
  return {
    parseStatus: "ready",
    documentVersionId: target.documentVersionId,
    irObjectKey: result.irObjectKey,
    irSha256: result.irSha256,
    parser: result.parser,
    parserVersion: result.parserVersion,
    pageCount: result.pageCount,
  };
}
