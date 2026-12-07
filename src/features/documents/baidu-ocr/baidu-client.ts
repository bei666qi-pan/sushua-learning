import {capacityFetch} from '../../capacity/provider-fetch';
import { ProxyAgent } from "undici";
import { DocumentParseError } from "../document-parser";

export const BAIDU_OCR_TOKEN_PATH = "/oauth/2.0/token";
export const BAIDU_OCR_PARSE_PATH = "/rest/2.0/ocr/v1/general_basic";
export const BAIDU_OCR_PROVIDER = "baidu-ocr";
export const BAIDU_OCR_PRODUCT = "general-basic";
export const BAIDU_OCR_ENGINE_VERSION = "general-basic-v1";
export const BAIDU_OCR_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

export type BaiduOcrClientConfig = {
  apiKey: string;
  secretKey: string;
  baseUrl: string;
  timeoutMs: number;
  maxPages: number;
  proxyUrl?: string;
  fetch?: typeof fetch;
};

export type BaiduOcrWord = {
  words: string;
  probability?: { variance?: number; average?: number; min?: number };
};

export type BaiduOcrParseSuccess = {
  logId: string;
  words: BaiduOcrWord[];
  /** Pages actually recognized (PDF input); images always 1. */
  pagesRecognized: number;
  duration: number;
};

export type BaiduOcrInputKind = "image" | "pdf";

type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function createBaiduOcrClient(input: BaiduOcrClientConfig) {
  const endpoint = parseEndpoint(input.baseUrl);
  if (!credential(input.apiKey) || !credential(input.secretKey)) {
    throw new Error("invalid_baidu_ocr_credentials");
  }
  if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 100 || input.timeoutMs > 1_800_000) {
    throw new Error("invalid_baidu_ocr_timeout");
  }
  if (!Number.isInteger(input.maxPages) || input.maxPages < 1 || input.maxPages > 1000) {
    throw new Error("invalid_baidu_ocr_max_pages");
  }
  const fetchImpl = input.fetch ?? capacityFetch('baidu-ocr');
  const dispatcher = input.proxyUrl ? createProxyDispatcher(input.proxyUrl) : undefined;
  const cacheKey = `${input.apiKey}\n${input.secretKey}\n${endpoint.origin}`;

  async function fetchJson(url: URL, init: RequestInit, signal: AbortSignal): Promise<Record<string, unknown>> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), input.timeoutMs);
    const requestSignal = AbortSignal.any([signal, timeout.signal]);
    try {
      let response: Response;
      try {
        response = await fetchImpl(url, { ...init, signal: requestSignal, dispatcher } as RequestInit);
      } catch {
        if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
        throw new DocumentParseError("ocr_unavailable", true);
      }
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new DocumentParseError("ocr_unavailable", true);
      }
      if (response.status === 401 || response.status === 403) {
        throw new DocumentParseError("ocr_auth_failed", false);
      }
      const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (!contentType.includes("application/json")) {
        throw new DocumentParseError(response.ok ? "ocr_output_invalid" : "ocr_unavailable", response.status >= 500);
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > BAIDU_OCR_MAX_RESPONSE_BYTES) {
        throw new DocumentParseError("ocr_output_invalid", false);
      }
      let text: string;
      try {
        text = await readLimited(response, BAIDU_OCR_MAX_RESPONSE_BYTES);
      } catch (error) {
        if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
        if (timeout.signal.aborted) throw new DocumentParseError("ocr_unavailable", true);
        if (error instanceof DocumentParseError) throw error;
        throw new DocumentParseError("ocr_output_invalid", false);
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new DocumentParseError("ocr_output_invalid", false);
      }
      if (!isRecord(body)) throw new DocumentParseError("ocr_output_invalid", false);
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  async function accessToken(signal: AbortSignal): Promise<string> {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() + TOKEN_REFRESH_MARGIN_MS) return cached.token;
    const url = new URL(BAIDU_OCR_TOKEN_PATH, endpoint);
    url.searchParams.set("grant_type", "client_credentials");
    url.searchParams.set("client_id", input.apiKey);
    url.searchParams.set("client_secret", input.secretKey);
    const body = await fetchJson(url, { method: "POST" }, signal);
    const token = typeof body.access_token === "string" ? body.access_token : "";
    if (!token) throw new DocumentParseError("ocr_auth_failed", false);
    const expiresIn = typeof body.expires_in === "number" && Number.isFinite(body.expires_in)
      ? Math.max(60, Math.round(body.expires_in))
      : 30 * 24 * 3600;
    tokenCache.set(cacheKey, { token, expiresAt: Date.now() + expiresIn * 1000 });
    return token;
  }

  return {
    async request(path: string, form: URLSearchParams, signal: AbortSignal) {
      if (!['/rest/2.0/brain/online/v2/paddle-vl-parser/task', '/rest/2.0/brain/online/v2/paddle-vl-parser/task/query'].includes(path)) throw new Error('invalid_baidu_ocr_path');
      const url = new URL(path, endpoint);
      url.searchParams.set('access_token', await accessToken(signal));
      const body = await fetchJson(url, {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body:form.toString()}, signal);
      if (body.error_code !== undefined ? Number(body.error_code) !== 0 : Boolean(body.error_msg) && !body.result) throw new DocumentParseError('ocr_unavailable', true);
      return body;
    },
    async parse(
      file: Uint8Array,
      signal: AbortSignal,
      input_: { kind: BaiduOcrInputKind; pageNumber?: number },
    ): Promise<BaiduOcrParseSuccess> {
      const started = Date.now();
      const token = await accessToken(signal);
      const url = new URL(BAIDU_OCR_PARSE_PATH, endpoint);
      url.searchParams.set("access_token", token);
      const form = new URLSearchParams();
      const encoded = Buffer.from(file).toString("base64");
      if (input_.kind === "pdf") {
        form.set("pdf_file", encoded);
        // general_basic recognizes one selected page, not a page range.
        const pageNumber=input_.pageNumber??1;
        if(!Number.isSafeInteger(pageNumber)||pageNumber<1||pageNumber>10000)throw new DocumentParseError('ocr_file_rejected',false);
        form.set("pdf_file_num",String(pageNumber));
      } else {
        form.set("image", encoded);
      }
      form.set("probability", "true");
      const body = await fetchJson(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form.toString(),
      }, signal);
      if (body.error_code !== undefined || body.error_msg !== undefined) {
        const code = typeof body.error_code === "number" && Number.isInteger(body.error_code) ? body.error_code : -1;
        const mapped = mapBaiduOcrCode(code);
        throw new DocumentParseError(mapped.code, mapped.retryable);
      }
      const words = Array.isArray(body.words_result) ? body.words_result.filter(isWord) : [];
      if (body.words_result !== undefined && !Array.isArray(body.words_result)) {
        throw new DocumentParseError("ocr_output_invalid", false);
      }
      return {
        logId: String(body.log_id ?? "unknown"),
        words,
        pagesRecognized: 1,
        duration: Date.now() - started,
      };
    },
  };
}

export function mapBaiduOcrCode(code: number): { code: string; retryable: boolean } {
  if (code === 110 || code === 111) return { code: "ocr_auth_failed", retryable: true };
  if (code === 17 || code === 19) return { code: "ocr_quota_exhausted", retryable: false };
  if (code === 18) return { code: "ocr_unavailable", retryable: true };
  if (code >= 216000 && code <= 219999) return { code: "ocr_file_rejected", retryable: false };
  if (code >= 282000 && code <= 282999) return { code: "ocr_unavailable", retryable: true };
  if (code === 100) return { code: "ocr_file_rejected", retryable: false };
  return { code: "ocr_output_invalid", retryable: false };
}

function isWord(value: unknown): value is BaiduOcrWord {
  return typeof value === "object" && value !== null && typeof (value as { words?: unknown }).words === "string";
}

function createProxyDispatcher(proxyUrl: string): unknown {
  let url: URL;
  try {
    url = new URL(proxyUrl);
  } catch {
    throw new Error("invalid_baidu_ocr_proxy_url");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid_baidu_ocr_proxy_url");
  return new ProxyAgent(url.toString());
}

function parseEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid_baidu_ocr_base_url");
  }
  if (!["http:", "https:"].includes(url.protocol)
    || url.username || url.password || url.search || url.hash) {
    throw new Error("invalid_baidu_ocr_base_url");
  }
  return url;
}

async function readLimited(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new DocumentParseError("ocr_output_invalid", false);
    return text;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > maxBytes) throw new DocumentParseError("ocr_output_invalid", false);
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function credential(value: string) {
  return typeof value === "string" && value.length >= 1 && value.length <= 256 && !/[\r\n]/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
