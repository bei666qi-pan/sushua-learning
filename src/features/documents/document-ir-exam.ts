import { blockSourceHash } from "./document-ir";

const OPTION_LINE = /^(?:[A-Ha-h][\.、．)]|[（(][A-Ha-h][）)])\s*\S/;
const STEM_LINE = /^(?:\d{1,3}[\.、．)]|[（(]\d{1,3}[）)])\s*\S/;

export function splitExamText(text: string) {
  if (!/(?:^|\n)\s*[A-Ha-h][\.、．)]\s+\S/.test(text)) return undefined;
  const parts = text
    .split(/(?=(?:^|\n)\s*(?:\d{1,3}[\.、．)]|[（(]\d{1,3}[）)])\s+)/)
    .map((part) => part.replace(/^\n/, "").trim())
    .filter(Boolean);
  return parts.length >= 2 ? parts : undefined;
}

export function groupAdjacentExamBlocks(
  blocks: Array<Record<string, unknown>>,
  parserVersion: string,
  sourceSha256: string,
) {
  const grouped: Array<Record<string, unknown>> = [];
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    const text = typeof block.text === "string" ? block.text : "";
    if (block.blockType === "text" && STEM_LINE.test(text)) {
      const options: Array<Record<string, unknown>> = [];
      let next = index + 1;
      while (next < blocks.length && blocks[next].blockType === "text" && OPTION_LINE.test(String(blocks[next].text ?? ""))) {
        options.push(blocks[next]);
        next += 1;
      }
      if (options.length >= 2) {
        const merged = [text, ...options.map((item) => String(item.text))].join("\n");
        const bbox = Array.isArray(block.bbox) ? block.bbox as number[] : [0, 0, 1, 1];
        grouped.push({
          ...block,
          blockType: "question_candidate",
          text: merged,
          markdown: merged,
          sourceHash: blockSourceHash(parserVersion, merged, bbox, sourceSha256),
        });
        index = next;
        continue;
      }
    }
    grouped.push(block);
    index += 1;
  }
  return grouped;
}

export function isExamQuestionBlock(text: string) {
  return STEM_LINE.test(text) && /(?:^|\n)\s*[A-Ha-h][\.、．)]\s+\S/.test(text);
}

export function isStandaloneFormula(text: string) {
  return /^\$\$[\s\S]+\$\$$/.test(text) || /^\\\[[\s\S]+\\\]$/.test(text);
}
