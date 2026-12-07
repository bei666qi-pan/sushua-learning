export type VideoStream = {
  index: number;
  codec_type?: string;
  codec_name?: string;
  tags?: { language?: string };
};

export type SubtitleCue = { text: string; startMs: number; endMs: number };

export type SelectedSubtitle = { index: number; codecName: string; language?: string };

export type SubtitleQualityFailure = "empty_output" | "too_short" | "control_chars" | "low_coverage";

const TEXT_CODECS = new Set([
  "mov_text", "subrip", "srt", "ass", "ssa", "webvtt", "text", "ttxt",
  "hdmv_text_subtitle", "eia_608", "microdvd", "sami", "realtext", "subviewer",
  "jacosub", "stl", "vplayer",
]);
const IMAGE_CODECS = new Set([
  "dvd_subtitle", "dvb_subtitle", "hdmv_pgs_subtitle", "xsub", "dvb_teletext",
]);

export function isImageSubtitleCodec(codecName: string | undefined): boolean {
  return !!codecName && IMAGE_CODECS.has(codecName.toLowerCase());
}

export function isTextSubtitleCodec(codecName: string | undefined): boolean {
  return !!codecName && TEXT_CODECS.has(codecName.toLowerCase());
}

export function selectTextSubtitleStream(streams: VideoStream[]): SelectedSubtitle | undefined {
  const text = streams
    .filter((stream) => stream.codec_type === "subtitle" && Number.isInteger(stream.index) && stream.index >= 0 && isTextSubtitleCodec(stream.codec_name))
    .sort((left, right) => left.index - right.index);
  if (!text.length) return undefined;
  const chinese = text.find((stream) => isChinese(stream.tags?.language));
  const chosen = chinese ?? text[0];
  return {
    index: chosen.index,
    codecName: chosen.codec_name!.toLowerCase(),
    ...(chosen.tags?.language ? { language: chosen.tags.language } : {}),
  };
}

export function hasImageSubtitleStream(streams: VideoStream[]): boolean {
  return streams.some((stream) => stream.codec_type === "subtitle" && isImageSubtitleCodec(stream.codec_name));
}

export function parseSubtitleCues(body: string, format: "webvtt" | "srt"): SubtitleCue[] {
  if (typeof body !== "string" || body.length > 4 * 1024 * 1024) return [];
  const normalized = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trimEnd()).filter((line, index, all) => index < all.length - 1 || line.trim());
    if (!lines.length) continue;
    const header = lines[0].trim();
    if (/^WEBVTT\b/i.test(header) || /^NOTE\b/i.test(header) || /^(STYLE|REGION)\b/i.test(header)) continue;
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    if (timingIndex > 1) continue;
    const timing = parseTiming(lines[timingIndex], format);
    if (!timing) continue;
    const text = cleanCaption(lines.slice(timingIndex + 1).join("\n"));
    if (!text) continue;
    if (timing.endMs <= timing.startMs) continue;
    cues.push({ text, startMs: timing.startMs, endMs: timing.endMs });
    if (cues.length > 10000) break;
  }
  cues.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  return cues.slice(0, 10000);
}

export function evaluateSubtitleQuality(input: { cues: SubtitleCue[]; durationMs: number }): {
  accepted: boolean;
  failures: SubtitleQualityFailure[];
} {
  const failures: SubtitleQualityFailure[] = [];
  const durationMs = input.durationMs;
  if (!Number.isSafeInteger(durationMs) || durationMs < 1) {
    return { accepted: false, failures: ["empty_output"] };
  }
  const cues = input.cues.filter((cue) => cue.endMs > cue.startMs && cue.startMs >= 0 && cue.endMs <= durationMs + 1000);
  const joined = cues.map((cue) => cue.text).join("\n");
  const significant = significantChars(joined);
  if (!cues.length || !significant.length) failures.push("empty_output");
  else if (significant.length < minimumChars(durationMs)) failures.push("too_short");
  const controlRatio = joined.length ? countControls(joined) / joined.length : 0;
  if (joined.length && controlRatio > 0.15) failures.push("control_chars");
  if (cues.length && durationMs > 0) {
    const start = Math.min(...cues.map((cue) => cue.startMs));
    const end = Math.min(durationMs, Math.max(...cues.map((cue) => cue.endMs)));
    if ((end - start) / durationMs < 0.15) failures.push("low_coverage");
  }
  return { accepted: failures.length === 0, failures };
}

function minimumChars(durationMs: number): number {
  return Math.max(4, Math.round(durationMs / 15000));
}

function isChinese(language: string | undefined): boolean {
  if (!language) return false;
  const value = language.trim().toLowerCase().replace(/_/g, "-");
  return value === "chi" || value === "zho" || value === "zh" || value === "cn"
    || value.startsWith("zh-") || value.startsWith("chi-") || value.startsWith("zho-");
}

function parseTiming(line: string, format: "webvtt" | "srt"): { startMs: number; endMs: number } | undefined {
  const match = line.trim().match(/^(.+?)\s+-->\s+(\S+)/);
  if (!match) return undefined;
  const startMs = parseTimestamp(match[1], format);
  const endMs = parseTimestamp(match[2], format);
  if (startMs === undefined || endMs === undefined) return undefined;
  return { startMs, endMs };
}

function parseTimestamp(value: string, format: "webvtt" | "srt"): number | undefined {
  const token = value.trim().split(/\s+/)[0];
  const separator = format === "srt" ? "," : "\\.";
  const long = token.match(new RegExp(`^(\\d{1,3}):(\\d{2}):(\\d{2})${separator}(\\d{3})$`));
  if (long) {
    return timestampParts(long[1], long[2], long[3], long[4]);
  }
  const short = token.match(new RegExp(`^(\\d{2}):(\\d{2})${separator}(\\d{3})$`));
  if (!short) return undefined;
  return timestampParts("0", short[1], short[2], short[3]);
}

function timestampParts(hours: string, minutes: string, seconds: string, millis: string): number | undefined {
  const parsed = [hours, minutes, seconds, millis].map(Number);
  if (!parsed.every(Number.isFinite) || parsed[1] > 59 || parsed[2] > 59) return undefined;
  return parsed[0] * 3600000 + parsed[1] * 60000 + parsed[2] * 1000 + parsed[3];
}

export function cleanCaption(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\[Nnh]/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function significantChars(value: string): string {
  return value.replace(/[\s\p{P}\p{S}]/gu, "");
}

function countControls(value: string): number {
  let count = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 0x7f && code < 0xa0) || (code >= 0x200b && code <= 0x200f) || code === 0xfeff) count += 1;
  }
  return count;
}
