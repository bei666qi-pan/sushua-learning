import { createHash } from "node:crypto";

import type { JobHandler } from "@/features/jobs/bullmq-job-worker";
import { JobExecutionError } from "@/features/jobs/bullmq-job-worker";
import type { ObjectMetadata, ObjectRef } from "@/features/storage/storage";
import type { SourceAssetScanResult, SourceAssetScanTarget } from "./source-asset-scan";

type SourceAssetScans = {
  getTarget(jobId: string, expectedAttempt: number): Promise<SourceAssetScanTarget>;
  record(jobId: string, expectedAttempt: number, result: SourceAssetScanResult): Promise<{
    status: string;
    replayed: boolean;
    nextJob?: import("@sushua/job-contracts").JobEnvelope;
  }>;
};

export type SourceObjectReader = {
  read(ref: ObjectRef, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>;
};

export function createFileScanHandler(input: {
  scans: SourceAssetScans;
  storage: { stat(ref: ObjectRef): Promise<ObjectMetadata> };
  reader: SourceObjectReader;
  dispatcher: { dispatch(job: import("@sushua/job-contracts").JobEnvelope): Promise<void> };
}): JobHandler {
  return async ({ job, signal, reportProgress }) => {
    signal.throwIfAborted();
    const target = await input.scans.getTarget(job.id, job.attempt);
    if (target.assetId !== job.resourceId || target.workspaceId !== job.workspaceId) {
      throw new JobExecutionError("scan_target_mismatch", { retryable: false });
    }
    if (target.scanStatus === "clean") {
      const nextJobId = await scheduleParse(await input.scans.record(job.id, job.attempt, {
        status: "clean",
        actualSha256: target.sha256,
      }));
      return { checkpoint: { ...cleanCheckpoint(target), nextJobId } };
    }
    if (target.scanStatus === "infected") {
      throw new JobExecutionError("malware_detected", { retryable: false });
    }
    if (target.scanStatus === "failed") {
      throw new JobExecutionError(target.scanErrorCode ?? "scan_already_failed", { retryable: false });
    }

    await reportProgress({ phase: "file_scan", percent: 10, messageCode: "scan_target_verified" });
    let metadata: ObjectMetadata;
    try {
      metadata = await input.storage.stat({ key: target.objectKey });
    } catch {
      return fail("storage_read_failed", true);
    }
    if (!metadataMatches(target, metadata)) {
      await input.scans.record(job.id, job.attempt, { status: "failed", errorCode: "object_metadata_mismatch" });
      throw new JobExecutionError("object_metadata_mismatch", { retryable: false });
    }

    await reportProgress({ phase: "file_scan", percent: 40, messageCode: "verifying_bytes" });
    let source: AsyncIterable<Uint8Array>;
    try {
      source = await input.reader.read({ key: target.objectKey }, signal);
    } catch {
      return fail("storage_read_failed", true);
    }
    let evidence: {sizeBytes: number; sha256: string};
    try {
      evidence = await verifyBytes(source, target.sizeBytes, signal);
    } catch (error) {
      if (error instanceof JobExecutionError) return fail(error.code, error.retryable);
      return fail("storage_read_failed", true);
    }

    if (evidence.sizeBytes !== target.sizeBytes || evidence.sha256 !== target.sha256) {
      await input.scans.record(job.id, job.attempt, {
        status: "failed",
        actualSha256: evidence.sha256,
        errorCode: "object_integrity_mismatch",
      });
      throw new JobExecutionError("object_integrity_mismatch", { retryable: false });
    }
    const recorded = await input.scans.record(job.id, job.attempt, { status: "clean", actualSha256: evidence.sha256 });
    const nextJobId = await scheduleParse(recorded);
    const checkpoint = { ...cleanCheckpoint(target), nextJobId };
    await reportProgress({ phase: "file_scan", percent: 100, messageCode: "file_integrity_verified" }, checkpoint);
    return { checkpoint };

    async function fail(code: string, retryable: boolean): Promise<never> {
      if (!retryable || job.attempt >= job.maxAttempts) {
        await input.scans.record(job.id, job.attempt, { status: "failed", errorCode: code });
      }
      throw new JobExecutionError(code, { retryable });
    }

    async function scheduleParse(recorded: { nextJob?: import("@sushua/job-contracts").JobEnvelope }) {
      if (!recorded.nextJob) throw new JobExecutionError("parse_schedule_missing", { retryable: true });
      try {
        await input.dispatcher.dispatch(recorded.nextJob);
        return recorded.nextJob.id;
      } catch {
        throw new JobExecutionError("job_dispatch_failed", { retryable: true });
      }
    }
  };
}

function metadataMatches(target: SourceAssetScanTarget, metadata: ObjectMetadata) {
  return metadata.ref.key === target.objectKey
    && metadata.sizeBytes === target.sizeBytes
    && metadata.sha256 === target.sha256
    && metadata.mimeType === target.mimeType;
}

async function verifyBytes(source: AsyncIterable<Uint8Array>, maxBytes: number, signal: AbortSignal) {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  for await (const chunk of source) {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new Error("invalid_storage_chunk");
    sizeBytes += chunk.byteLength;
    if (sizeBytes > maxBytes) throw new JobExecutionError("object_integrity_mismatch", {retryable: false});
    hash.update(chunk);
  }
  signal.throwIfAborted();
  return {sizeBytes, sha256: hash.digest("hex")};
}

// Existing file.scan jobs and clean database states are retained for compatibility.
// New jobs verify object integrity only; this is not a malware scan.
function cleanCheckpoint(target: SourceAssetScanTarget) {
  return { scanStatus: "clean", assetId: target.assetId, sha256: target.sha256 };
}
