export const MARKITDOWN_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  // XLSX 是结构化 zip/XML：MarkItDown 直接读单元格，准确率与速度都远优于 OCR。
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

export const OCR_DIRECT_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/tiff",
]);

export type ParseRouteReason =
  | "digital_document"
  | "image_requires_ocr"
  | "office_requires_ocr"
  | "pdf_scanned_or_image"
  | "markitdown_not_applicable";

export type PdfTextProbe = {
  pages: number;
  chars: number;
  kind?: "digital" | "scanned" | "unknown";
};

export type ParseRoute = {
  engine: "markitdown" | "ocr";
  reason: ParseRouteReason;
};

export function documentParseCapabilityError(mimeType:string,available:{ocr?:boolean;audio?:boolean}){
  if((mimeType.startsWith('audio/')||mimeType==='video/mp4')&&!available.audio)return 'audio_parser_unavailable';
  if((mimeType.startsWith('image/')||OCR_DIRECT_MIME_TYPES.has(mimeType))&&!available.ocr)return 'ocr_not_configured';
  return null;
}

export function routeDocumentParse(input: {
  mimeType: string;
  sizeBytes: number;
  probe?: PdfTextProbe;
}): ParseRoute {
  if (OCR_DIRECT_MIME_TYPES.has(input.mimeType)) {
    return {
      engine: "ocr",
      reason: input.mimeType.startsWith("image/") ? "image_requires_ocr" : "office_requires_ocr",
    };
  }
  if (input.mimeType === "application/pdf" && isScannedPdf(input)) {
    return { engine: "ocr", reason: "pdf_scanned_or_image" };
  }
  if (MARKITDOWN_MIME_TYPES.has(input.mimeType)) {
    return { engine: "markitdown", reason: "digital_document" };
  }
  if (input.mimeType.startsWith("image/")) {
    return { engine: "ocr", reason: "image_requires_ocr" };
  }
  return { engine: "ocr", reason: "markitdown_not_applicable" };
}

function isScannedPdf(input: { sizeBytes: number; probe?: PdfTextProbe }) {
  const probe = input.probe;
  if (!probe) return false;
  if (probe.kind === "scanned") return true;
  if (probe.kind === "digital") return false;
  const pages = Math.max(1, probe.pages);
  const chars = Math.max(0, probe.chars);
  if (chars === 0 && input.sizeBytes >= 20_000) return true;
  return chars < Math.max(20, pages * 12) && input.sizeBytes >= 30_000;
}
