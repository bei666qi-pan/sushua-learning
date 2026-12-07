/** Shared browser/API contract; parsers still verify the actual file contents. */
export const STUDY_DOCUMENT_MAX_BYTES = 500 * 1024 * 1024;
export const TENCENT_OFFICE_MAX_BYTES = 200 * 1024 * 1024;
export const STUDY_VIDEO_MAX_BYTES = 512 * 1024 * 1024;
export const STUDY_AUDIO_MAX_BYTES = 512 * 1024 * 1024;

const TYPES: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff",
  mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", webm: "audio/webm",
};
export const UPLOAD_ACCEPT = Object.keys(TYPES).map((extension) => `.${extension}`).join(",");
export const UPLOAD_FORMATS = "PDF、DOC、DOCX、PPT、PPTX、XLS、XLSX、TXT、MD、JPG、PNG、WebP、BMP、TIFF、MP3、WAV、M4A、MP4";
export const TENCENT_OFFICE_MIME_TYPES = new Set([
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
export const isAudioMedia = (mime: string) => mime.startsWith("audio/") || mime === "video/mp4";
export const isPlainTextMedia = (mime: string) => mime === "text/plain" || mime === "text/markdown";
export function studyFileLimit(mime: string) {
  if (mime === "video/mp4") return STUDY_VIDEO_MAX_BYTES;
  if (mime.startsWith("audio/")) return STUDY_AUDIO_MAX_BYTES;
  if (TENCENT_OFFICE_MIME_TYPES.has(mime)) return TENCENT_OFFICE_MAX_BYTES;
  return STUDY_DOCUMENT_MAX_BYTES;
}
export function validateStudyFile(file: { name: string; size: number; type: string }): string {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const mime = TYPES[extension];
  if (!mime) throw new Error(`不支持此格式，请选择 ${UPLOAD_FORMATS} 文件`);
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > studyFileLimit(mime)) {
    throw new Error("请选择非空文件：Office 文档不超过 200MB，其他文档和图片不超过 500MB，录音不超过 512MB，视频不超过 512MB");
  }
  const aliases: Record<string, string> = {
    "video/webm": "audio/webm",
    "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav",
    "audio/x-m4a": "audio/mp4",
    "audio/m4a": "audio/mp4",
    "image/jpg": "image/jpeg",
    "image/x-ms-bmp": "image/bmp",
    "image/tif": "image/tiff",
    "text/x-markdown": "text/markdown",
  };
  const given = file.type.toLowerCase();
  if (given && given !== "application/octet-stream" && (aliases[given] ?? given) !== mime) {
    throw new Error("文件类型与扩展名不一致，请确认文件格式后重试");
  }
  return mime;
}
