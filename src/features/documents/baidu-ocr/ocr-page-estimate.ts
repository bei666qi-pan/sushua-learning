import { inflateRawSync } from "node:zlib";

export function estimateParsePages(mimeType: string, content: Uint8Array): number | undefined {
  if (mimeType.startsWith("image/")) return 1;
  if (mimeType === "application/pdf") return estimatePdfPages(content);
  if (mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation") {
    return estimatePptxSlides(content);
  }
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return estimateDocxPages(content);
  }
  return undefined;
}

function estimateDocxPages(content: Uint8Array) {
  const xml = readZipEntry(Buffer.from(content), "docProps/app.xml");
  if (!xml) return undefined;
  const match = xml.toString("utf8").match(/<Pages>(\d+)<\/Pages>/i);
  const pages = Number(match?.[1]);
  return Number.isInteger(pages) && pages >= 1 && pages <= 100_000 ? pages : undefined;
}

function readZipEntry(archive: Buffer, expectedName: string): Buffer | undefined {
  const centralSignature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let offset = archive.indexOf(centralSignature); offset >= 0; offset = archive.indexOf(centralSignature, offset + 4)) {
    if (offset + 46 > archive.length) break;
    const nameLength = archive.readUInt16LE(offset + 28);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (name !== expectedName) continue;
    return inflateZipEntry(
      archive,
      archive.readUInt32LE(offset + 42),
      archive.readUInt16LE(offset + 10),
      archive.readUInt32LE(offset + 20),
      archive.readUInt32LE(offset + 24),
    );
  }
  // Small fixtures and a few minimal producers omit a central directory.
  const localSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  for (let offset = archive.indexOf(localSignature); offset >= 0; offset = archive.indexOf(localSignature, offset + 4)) {
    if (offset + 30 > archive.length) break;
    const nameLength = archive.readUInt16LE(offset + 26);
    const name = archive.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    if (name !== expectedName) continue;
    return inflateZipEntry(
      archive,
      offset,
      archive.readUInt16LE(offset + 8),
      archive.readUInt32LE(offset + 18),
      archive.readUInt32LE(offset + 22),
    );
  }
  return undefined;
}

function inflateZipEntry(archive: Buffer, localOffset: number, method: number, compressedSize: number, size: number) {
  if (localOffset + 30 > archive.length || compressedSize > 4 * 1024 * 1024 || size > 4 * 1024 * 1024) return undefined;
  const nameLength = archive.readUInt16LE(localOffset + 26);
  const extraLength = archive.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLength + extraLength;
  const compressed = archive.subarray(start, start + compressedSize);
  if (compressed.length !== compressedSize) return undefined;
  try {
    if (method === 0) return compressed;
    if (method === 8) return inflateRawSync(compressed, { maxOutputLength: 4 * 1024 * 1024 });
  } catch {
    return undefined;
  }
  return undefined;
}

function estimatePdfPages(content: Uint8Array) {
  const text = Buffer.from(content).toString("latin1");
  const counts = [
    ...text.matchAll(/\/Type\s*\/Pages\b[^>]*\/Count\s+(\d+)/g),
    ...text.matchAll(/\/Count\s+(\d+)[^>]*\/Type\s*\/Pages\b/g),
  ].map((match) => Number(match[1])).filter((value) => Number.isInteger(value) && value >= 1 && value <= 1000);
  if (counts.length) return Math.max(...counts);
  const pages = [...text.matchAll(/\/Type\s*\/Page(?![sA-Za-z])/g)].length;
  return pages >= 1 ? Math.min(pages, 1000) : undefined;
}

function estimatePptxSlides(content: Uint8Array) {
  const text = Buffer.from(content).toString("latin1");
  const slides = new Set<string>();
  for (const match of text.matchAll(/ppt\/slides\/slide(\d+)\.xml/g)) slides.add(match[1]);
  return slides.size >= 1 ? Math.min(slides.size, 1000) : undefined;
}
