import {allowEnergyQuantity,requireEnergyQuantity} from '@/features/energy/server';
import {audioSourceHash} from '../audio/audio-document-ir';
import {TIMED_TRANSCRIPT_HEADER,validateSegments} from '../courses/link-contract';
import { createHash } from "node:crypto";
import type { SourceObjectReader } from "@/features/security/file-scan-handler";
import { validateObjectRef, type ObjectRef } from "@/features/storage/storage";
import { DocumentParseError, type DocumentParser } from "./document-parser";
import { isPlainTextMedia, studyFileLimit } from "../uploads/file-policy";
import { blockSourceHash } from "./document-ir";

export const PLAIN_TEXT_PARSER = "plain-text";
export const PLAIN_TEXT_VERSION = "1.1.7";
/** 大题库按题号切开，避免整篇挤进一块导致原题溯源和索引过慢。 */
const PAGE_CHARS = 8000;
const Q_START = /^\s*(?:第\s*\d{1,3}\s*题|\(?\d{1,3}\s*[).、.:：])/;

function splitTextLine(line:string,limit:number){
 const parts:string[]=[];
 for(let start=0;start<line.length;){
  let end=Math.min(start+limit,line.length);
  const last=line.charCodeAt(end-1);
  if(end<line.length&&last>=0xd800&&last<=0xdbff)end--;
  parts.push(line.slice(start,end));start=end;
 }
 return parts.length?parts:[''];
}

export function paginatePlainText(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  const numbered=normalized.split('\n').some(line=>Q_START.test(line));
  const pageChars=numbered?PAGE_CHARS:1000;
  if (normalized.length <= pageChars) return [normalized];
  const pages: string[] = [];
  let buf: string[] = [];
  let size = 0;
  const lines=normalized.split('\n').flatMap(line=>!numbered?splitTextLine(line,pageChars):[line]);
  for (const line of lines) {
    const start = Q_START.test(line);
    if (buf.length && (numbered?size >= pageChars && start:size+line.length>pageChars)) {
      pages.push(buf.join("\n").trim());
      buf = [line];
      size = line.length + 1;
      continue;
    }
    buf.push(line);
    size += line.length + 1;
  }
  if (buf.length) pages.push(buf.join("\n").trim());
  return pages.filter(Boolean);
}

export function createPlainTextParser(input: {
  reader: SourceObjectReader;
  writer: { write(ref: ObjectRef, body: Buffer, signal: AbortSignal): Promise<void> };
}): DocumentParser {
  return {
    async parse(target, signal) {
      try {
        signal.throwIfAborted();
        if (!isPlainTextMedia(target.mimeType)) throw new DocumentParseError("document_format_unsupported", false);
        const prefix = `tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
        validateObjectRef({ key: target.sourceObjectKey });
        if (!target.sourceObjectKey.startsWith(prefix)
          || !Number.isSafeInteger(target.sizeBytes)
          || target.sizeBytes < 1
          || target.sizeBytes > studyFileLimit(target.mimeType)) {
          throw new DocumentParseError("invalid_document_content", false);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of await input.reader.read({ key: target.sourceObjectKey }, signal)) {
          signal.throwIfAborted();
          size += chunk.byteLength;
          if (size > target.sizeBytes) throw new DocumentParseError("invalid_document_content", false);
          chunks.push(Buffer.from(chunk));
        }
        const content = Buffer.concat(chunks);
        if (size !== target.sizeBytes || createHash("sha256").update(content).digest("hex") !== target.sourceSha256) {
          throw new DocumentParseError("invalid_document_content", false);
        }
        const text = decodeText(content);
        if (!text) throw new DocumentParseError("invalid_document_content", false);
        const isTimed=text.startsWith(TIMED_TRANSCRIPT_HEADER);
        if(isTimed)await requireEnergyQuantity(Math.ceil(text.length/1000));
        const allowed=isTimed?Math.ceil(text.length/1000):await allowEnergyQuantity(Math.ceil(text.length/1000));
        const timed = isTimed ? validateSegments(JSON.parse(text.slice(TIMED_TRANSCRIPT_HEADER.length))) : undefined;
        // Stable complete pages let a later funded retry append without changing published sources.
        const fullPages=timed?[timed.map(s=>s.text).join("\n")]:paginatePlainText(text);
        let chars=0;
        const pages=fullPages.filter(page=>{chars+=page.length;return chars<=allowed*1000;});
        if(!pages.length)throw new DocumentParseError('energy_insufficient',false);
        const ir = {
          schemaVersion: "sushua.document-ir.v1" as const,
          document: {
            id: target.documentId,
            workspaceId: target.workspaceId,
            documentVersionId: target.documentVersionId,
            source: {
              assetId: target.sourceAssetId,
              objectKey: target.sourceObjectKey,
              sha256: target.sourceSha256,
              sizeBytes: target.sizeBytes,
              mimeType: target.mimeType,
            },
            parseConfig: target.parseConfig,
            parser: { name: PLAIN_TEXT_PARSER, version: PLAIN_TEXT_VERSION },
            ...(timed ? {routing:{mode:"audio",path:"subtitle_fast",confidenceStatus:"unmeasured"}} : {}),
            pages: pages.map((pageText, index) => {
              const bbox = [0, 0, 1, 1];
              return {
                pageNumber: index + 1,
                width: 1,
                height: 1,
                blocks: timed ? timed.map((segment,i)=>({blockId:`time-${i+1}`,blockType:"text",text:segment.text,markdown:segment.text,bbox,readingOrder:i,confidence:0,sourceTimeRangeMs:[segment.startMs,segment.endMs],sourceHash:audioSourceHash(segment.text,[segment.startMs,segment.endMs],target.sourceSha256,PLAIN_TEXT_VERSION)})) : [{
                  blockId: `block-${index + 1}`,
                  blockType: "text" as const,
                  text: pageText,
                  markdown: pageText,
                  bbox,
                  readingOrder: 0,
                  confidence: 1,
                  sourceHash: blockSourceHash(PLAIN_TEXT_VERSION, pageText, bbox, target.sourceSha256),
                }],
              };
            }),
          },
        };
        const body = Buffer.from(JSON.stringify(ir));
        const irSha256 = createHash("sha256").update(body).digest("hex");
        const irObjectKey = `${prefix}ir/${irSha256}.json`;
        await input.writer.write({ key: irObjectKey }, body, signal);
        return {
          irObjectKey,
          irSha256,
          parser: PLAIN_TEXT_PARSER,
          parserVersion: PLAIN_TEXT_VERSION,
          pageCount: pages.length,
          irSchemaVersion: "sushua.document-ir.v1",
        };
      } catch (error) {
      if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
        if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
        if (error instanceof DocumentParseError) throw error;
        throw new DocumentParseError("invalid_document_content", false);
      }
    },
  };
}

function decodeText(content: Buffer) {
  const utf16 = content[0] === 0xff && content[1] === 0xfe ? "utf-16le"
    : content[0] === 0xfe && content[1] === 0xff ? "utf-16be" : undefined;
  if (utf16) {
    // A BOM identifies the encoding. Strict decoding prevents truncated code units
    // from being published as successful learning material.
    return new TextDecoder(utf16, { fatal: true }).decode(content).trim();
  }
  let text = content.toString("utf8").replace(/^\uFEFF/, "").trimEnd();
  const badRatio = (text.match(/�/g)?.length ?? 0) / Math.max(text.length, 1);
  if (badRatio > 0.05) {
    try {
      text = new TextDecoder("gbk").decode(content).replace(/^\uFEFF/, "").trimEnd();
    } catch { /* keep utf-8 */ }
  }
  return text.trim();
}
