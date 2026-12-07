import {localizedFetch as fetch} from '@/i18n/browser';
export type SourceReviewPage = {
  id: string;
  documentVersionId: string;
  pageNumber: number;
  width: number;
  height: number;
  renderedImageKey?: string;
};

export type SourceReviewBlock = {
  id: string;
  pageId: string;
  documentVersionId: string;
  parentBlockId?: string;
  blockType: string;
  text?: string;
  markdown?: string;
  bbox: [number, number, number, number];
  readingOrder: number;
  confidence: number;
  sourceHash: string;
  sourceTimeRangeMs?: [number,number];
};

export type SourceReviewLocation = {
  block: Pick<SourceReviewBlock, "id" | "blockType" | "bbox" | "confidence" | "sourceHash" | "sourceTimeRangeMs">;
  page: Pick<SourceReviewPage, "id" | "documentVersionId" | "pageNumber" | "width" | "height">;
  documentVersion: { id: string; documentId: string };
  sourceQuote: string;
  sourceUrl: string;
  originalAvailable?: boolean;
  sourceMimeType?: string;
  previewImageUrl?: string;
  sourceUrlExpiresInSeconds: number;
};

export type SourceReviewBlockFilters = {
  minConfidence?: number;
  blockTypes?: string[];
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class SourceReviewApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "SourceReviewApiError";
  }
}

export function createSourceReviewClient(fetcher: FetchLike = fetch, options: { timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new Error("invalid_source_timeout");
  return {
    async listPages(documentVersionId: string, signal?: AbortSignal, cursor?:string): Promise<{ items: SourceReviewPage[]; nextCursor?: string }> {
      const payload = await getJson(`/api/v1/document-versions/${encodePath(documentVersionId)}/pages?limit=100${cursor?`&cursor=${encodeURIComponent(cursor)}`:""}`, fetcher, timeoutMs, signal);
      return {
        items: arrayOf(payload, "data.items").map(pageFromApi),
        ...(optionalString(recordAt(payload, "meta").next_cursor) ? { nextCursor: optionalString(recordAt(payload, "meta").next_cursor) } : {}),
      };
    },

    async listBlocks(pageId: string, filters: SourceReviewBlockFilters = {}, signal?: AbortSignal,cursor?:string): Promise<{ items: SourceReviewBlock[]; nextCursor?: string }> {
      const query = new URLSearchParams({ limit: "100" });
      if(cursor)query.set("cursor",cursor);
      for (const type of filters.blockTypes ?? []) query.append("type", type);
      if (filters.minConfidence !== undefined) query.set("min_confidence", String(filters.minConfidence));
      const payload = await getJson(`/api/v1/pages/${encodePath(pageId)}/blocks?${query.toString()}`, fetcher, timeoutMs, signal);
      return {
        items: arrayOf(payload, "data.items").map(blockFromApi),
        ...(optionalString(recordAt(payload, "meta").next_cursor) ? { nextCursor: optionalString(recordAt(payload, "meta").next_cursor) } : {}),
      };
    },

    async getBlockSource(blockId: string, signal?: AbortSignal): Promise<SourceReviewLocation> {
      return locationFromApi(await getJson(`/api/v1/blocks/${encodePath(blockId)}/source`, fetcher, timeoutMs, signal));
    },
  };
}

async function getJson(path: string, fetcher: FetchLike, timeoutMs: number, callerSignal?: AbortSignal): Promise<Record<string, unknown>> {
  callerSignal?.throwIfAborted();
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    const response = await fetcher(path, { headers: { accept: "application/json" }, signal });
    signal.throwIfAborted();
    const body = await response.json().catch(() => undefined);
    signal.throwIfAborted();
    if (!response.ok) {
      const error = recordAt(body, "error");
      throw new SourceReviewApiError(
        optionalString(error.message) ?? "来源读取暂时不可用",
        optionalString(error.code) ?? "source_review_request_failed",
        error.retryable === true,
      );
    }
    if (!isRecord(body) || !isRecord(body.data)) {
      throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
    }
    return body;
  } catch (error) {
    callerSignal?.throwIfAborted();
    if (deadline.signal.aborted) throw new SourceReviewApiError("来源读取超时，请重试", "source_review_timeout", true);
    if (error instanceof SourceReviewApiError) throw error;
    throw new SourceReviewApiError("来源读取请求失败，请检查网络后重试", "source_review_network_error", true);
  } finally { clearTimeout(timer); }
}

function pageFromApi(value: unknown): SourceReviewPage {
  const item = requireRecord(value);
  return {
    id: requireString(item.id),
    documentVersionId: requireString(item.document_version_id),
    pageNumber: requireNumber(item.page_number),
    width: requireNumber(item.width),
    height: requireNumber(item.height),
    ...(optionalString(item.rendered_image_key) ? { renderedImageKey: optionalString(item.rendered_image_key) } : {}),
  };
}

function blockFromApi(value: unknown): SourceReviewBlock {
  const item = requireRecord(value);
  return {
    id: requireString(item.id),
    pageId: requireString(item.page_id),
    documentVersionId: requireString(item.document_version_id),
    ...(optionalString(item.parent_block_id) ? { parentBlockId: optionalString(item.parent_block_id) } : {}),
    blockType: requireString(item.block_type),
    ...(optionalString(item.text) ? { text: optionalString(item.text) } : {}),
    ...(optionalString(item.markdown) ? { markdown: optionalString(item.markdown) } : {}),
    bbox: bboxFromApi(item.bbox),
    readingOrder: requireNumber(item.reading_order),
    confidence: requireNumber(item.confidence),
    sourceHash: requireString(item.source_hash),
    ...timeRangeFromApi(item.source_time_range_ms),
  };
}

function timeRangeFromApi(value:unknown):{sourceTimeRangeMs?:[number,number]}{
  if(value===undefined)return {};
  if(!Array.isArray(value)||value.length!==2||!value.every(Number.isSafeInteger)
    ||value[0]<0||value[1]<=value[0]||value[1]>86400000)throw new SourceReviewApiError('来源时间段无效，请重新加载','source_review_response_invalid',true);
  return {sourceTimeRangeMs:[value[0],value[1]]};
}

function locationFromApi(payload: Record<string, unknown>): SourceReviewLocation {
  const data = requireRecord(payload.data);
  const block = requireRecord(data.block);
  const page = requireRecord(data.page);
  const version = requireRecord(data.document_version);
  return {
    block: {
      id: requireString(block.id),
      blockType: requireString(block.block_type),
      bbox: bboxFromApi(block.bbox),
      confidence: requireNumber(block.confidence),
      sourceHash: requireString(block.source_hash),
      ...timeRangeFromApi(block.source_time_range_ms),
    },
    page: {
      id: requireString(page.id),
      documentVersionId: requireString(page.document_version_id),
      pageNumber: requireNumber(page.page_number),
      width: requireNumber(page.width),
      height: requireNumber(page.height),
    },
    documentVersion: { id: requireString(version.id), documentId: requireString(version.document_id) },
    sourceQuote: requireString(data.source_quote),
    sourceUrl: requireString(data.source_url),
    ...(data.original_available===false?{originalAvailable:false}:{}),
    ...(optionalString(data.preview_image_url)?{previewImageUrl:optionalString(data.preview_image_url)}:{}),
    ...(data.source_mime_type===undefined?{}:{sourceMimeType:requireString(data.source_mime_type)}),
    sourceUrlExpiresInSeconds: requireNumber(data.source_url_expires_in_seconds),
  };
}

function arrayOf(payload: Record<string, unknown>, path: string): unknown[] {
  const [first, second] = path.split(".");
  const value = first && second ? recordAt(payload, first)[second] : undefined;
  if (!Array.isArray(value)) throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
  return value;
}

function recordAt(value: unknown, key: string): Record<string, unknown> {
  return isRecord(value) && isRecord(value[key]) ? value[key] : {};
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
  return value;
}

function requireString(value: unknown): string {
  if (typeof value !== "string") throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requireNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
  }
  return value;
}

function bboxFromApi(value: unknown): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || value.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
    throw new SourceReviewApiError("来源返回格式无效，请稍后重试", "source_review_response_invalid", true);
  }
  return value as [number, number, number, number];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function encodePath(value: string): string {
  return encodeURIComponent(value);
}
