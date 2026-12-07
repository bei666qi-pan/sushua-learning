import { unzipSync } from "fflate";

export const PARSE_QUALITY_GATE_VERSION = "sushua.parse-quality-gate.v2";

export type ParseQualityFailure =
  | "empty_output"
  | "too_few_chars"
  | "replacement_garbage"
  | "control_chars"
  | "repeated_run"
  | "mojibake"
  | "low_unique_ratio"
  | "sparse_pages"
  | "layout_collapsed"
  | "markitdown_error_stub"
  | "embedded_media_without_text"
  | "binary_noise";

export type ParseQualityPage = {
  pageNumber?: number;
  markdown: string;
};

export type ParseQualityInput = {
  mimeType: string;
  sizeBytes: number;
  markdown?: string;
  pages?: ParseQualityPage[];
  estimatedPages?: number;
  embeddedMediaCount?: number;
};

export type ParseQualityVerdict = {
  accepted: boolean;
  score: number;
  failures: ParseQualityFailure[];
  warnings: string[];
  metrics: {
    chars: number;
    pages: number;
    blocks: number;
    charsPerPage: number;
    uniqueRatio: number;
    replacementRatio: number;
    cjkRatio: number;
    asciiLetterRatio: number;
  };
};

const ERROR_STUB = /traceback \(most recent call last\)|failed to convert|markitdown\.exceptions|pdfminer\.high_level/i;
const MOJIBAKE = /Ã[\u0080-\u00bf]|Â[\u0080-\u00bf]|ï»¿|å[\u0080-\u00bf]/g;
const FILLER = /[.\-_－—─━_＿…·=＊*~～]/g;

export function isUsefulParsePrefix(pages: ParseQualityPage[]): boolean {
  if (!pages.length) return false;
  return evaluateParseQuality({
    mimeType: "application/pdf",
    sizeBytes: 1024,
    pages,
  }).accepted;
}

export function evaluateParseQuality(input: ParseQualityInput): ParseQualityVerdict {
  const pages = normalizePages(input);
  const markdown = pages.map((page) => page.markdown).join("\n\n") || input.markdown || "";
  const prose = proseForQuality(markdown);
  const significant = significantChars(prose);
  const chars = significant.length;
  const unique = new Set([...significant]).size;
  const uniqueRatio = chars === 0 ? 0 : unique / chars;
  const replacementCount = (markdown.match(/\uFFFD/g) ?? []).length;
  const replacementRatio = markdown.length === 0 ? 0 : replacementCount / markdown.length;
  const controlCount = countControls(markdown);
  const controlRatio = markdown.length === 0 ? 0 : controlCount / markdown.length;
  const cjkCount = (significant.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const asciiCount = (significant.match(/[A-Za-z]/g) ?? []).length;
  const cjkRatio = chars === 0 ? 0 : cjkCount / chars;
  const asciiLetterRatio = chars === 0 ? 0 : asciiCount / chars;
  const blocks = countBlocks(prose);
  const pageCount = Math.max(pages.length, input.estimatedPages ?? pages.length, 1);
  const charsPerPage = chars / pageCount;
  const failures: ParseQualityFailure[] = [];
  const warnings: string[] = [];

  if (ERROR_STUB.test(markdown)) failures.push("markitdown_error_stub");
  const embeddedMediaCount = input.embeddedMediaCount ?? 0;
  if (embeddedMediaCount >= 2 && chars / embeddedMediaCount < 80) {
    failures.push("embedded_media_without_text");
  }
  if (chars === 0) failures.push("empty_output");
  else if (chars < 8 || (pageCount >= 3 && charsPerPage < 8 && chars < 80)) failures.push("too_few_chars");
  if (replacementRatio > 0.03) failures.push("replacement_garbage");
  if (controlRatio > 0.02) failures.push("control_chars");
  if (hasRepeatedRun(prose)) failures.push("repeated_run");
  if (isMojibake(markdown, cjkRatio)) failures.push("mojibake");
  if (isLowUnique({ chars, unique, uniqueRatio, cjkRatio, asciiLetterRatio })) failures.push("low_unique_ratio");
  if (isSparse(pages, chars)) failures.push("sparse_pages");
  if (isCollapsed(prose, chars, cjkRatio)) failures.push("layout_collapsed");
  if (isBinaryNoise(prose, chars)) failures.push("binary_noise");

  let score = 1;
  if (chars === 0) score = 0;
  else {
    if (chars < 80) score -= 0.15;
    if (uniqueRatio < 0.12) score -= 0.15;
    if (charsPerPage < 40 && pageCount >= 3) score -= 0.2;
    if (blocks < 2 && chars > 400) score -= 0.1;
    if (input.sizeBytes > 200_000 && chars < 120) score -= 0.2;
  }
  score = clamp01(score - failures.length * 0.25);
  if (failures.includes("empty_output") || failures.includes("markitdown_error_stub")) score = 0;
  if (cjkRatio === 0 && asciiLetterRatio < 0.2 && chars > 40) warnings.push("script_sparse");
  const accepted = failures.length === 0 && score >= 0.55;
  return {
    accepted,
    score,
    failures,
    warnings,
    metrics: {
      chars,
      pages: pageCount,
      blocks,
      charsPerPage,
      uniqueRatio,
      replacementRatio,
      cjkRatio,
      asciiLetterRatio,
    },
  };
}

export function countOfficeEmbeddedMedia(mimeType: string, content: Uint8Array) {
  const folder = mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ? "word/media/"
    : mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
      ? "ppt/media/"
      : undefined;
  if (!folder) return 0;
  try {
    return Object.entries(unzipSync(content)).filter(([name, bytes]) => (
      name.startsWith(folder)
      && /\.(?:png|jpe?g|webp|bmp|tiff?)$/i.test(name)
      && bytes.length > 0
    )).length;
  } catch {
    return 0;
  }
}

function normalizePages(input: ParseQualityInput): ParseQualityPage[] {
  if (Array.isArray(input.pages) && input.pages.length) {
    return input.pages.map((page, index) => ({
      pageNumber: page.pageNumber ?? index + 1,
      markdown: page.markdown ?? "",
    }));
  }
  const chunks = (input.markdown ?? "")
    .replace(/\r\n/g, "\n")
    .split(/\f|(?:^|\n)<!--\s*(?:page|slide)[^>]*-->/i)
    .map((chunk) => chunk.trim())
    .filter((chunk, index, all) => chunk.length > 0 || all.length === 1);
  if (!chunks.length) return [{ pageNumber: 1, markdown: "" }];
  return chunks.map((markdown, index) => ({ pageNumber: index + 1, markdown }));
}

function proseForQuality(markdown: string) {
  return markdown
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=\s]+/gi, " ");
}

function significantChars(value: string) {
  return value.replace(/[\s\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

function isLowUnique(input: {
  chars: number;
  unique: number;
  uniqueRatio: number;
  cjkRatio: number;
  asciiLetterRatio: number;
}) {
  if (input.chars < 80) return false;
  if (input.unique < 16) return true;
  if (input.cjkRatio >= 0.15) return false;
  return input.uniqueRatio < 0.08 && input.asciiLetterRatio > 0.4;
}

function countControls(value: string) {
  let count = 0;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 && char !== "\n" && char !== "\r" && char !== "\t") count += 1;
  }
  return count;
}

function hasRepeatedRun(value: string) {
  const compact = significantChars(value).replace(FILLER, "");
  if (compact.length < 80) return false;
  const match = compact.match(/(.)\1{79,}/u);
  if (!match) return false;
  return match[0].length / compact.length >= 0.2 || match[0].length >= 200;
}

function isMojibake(value: string, cjkRatio: number) {
  const hits = value.match(MOJIBAKE)?.length ?? 0;
  if (hits === 0) return false;
  if (cjkRatio > 0.05) return hits >= 3;
  return hits / Math.max(value.length, 1) > 0.02;
}

function isSparse(pages: ParseQualityPage[], chars: number) {
  if (pages.length < 3) return false;
  const thin = pages.filter((page) => significantChars(page.markdown).length < 10).length;
  return thin / pages.length > 0.7 && chars < pages.length * 40;
}

function isCollapsed(markdown: string, chars: number, cjkRatio: number) {
  if (chars < 400) return false;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n").filter((line) => line.trim());
  if (cjkRatio >= 0.2) {
    return !/[。！？；.!?;]/.test(markdown) && lines.length <= 1;
  }
  return lines.length <= 1 && !/\s{2,}|[#*-]/.test(markdown);
}

function isBinaryNoise(markdown: string, chars: number) {
  if (chars < 20) return false;
  const printable = (markdown.match(/[\t\r\n\u0020-\u007e\u00a0-\uffff]/g) ?? []).length;
  return printable / Math.max(markdown.length, 1) < 0.85;
}

function countBlocks(markdown: string) {
  return markdown
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean).length;
}

function clamp01(value: number) {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return Math.round(value * 1000) / 1000;
}
