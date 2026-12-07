/**
 * 引用（source_quote）比对工具。
 *
 * 解析产物里经常带着不可见空白——Word 文档尤其常见 NBSP(U+00A0)，中文排版还有
 * 全角空格(U+3000)、零宽字符等。模型在回填引文时无法稳定复现这些不可见码点，
 * 于是「原文包含引文」的逐字节 includes 会把等价引用判成「引用不符」，
 * 造成题目被大面积拒收（实测 5 道题里 4 道因此被丢）。
 *
 * 这里只归一化空白与零宽字符，其余字符仍要求逐字一致，
 * 因此不会放宽「引用必须真实出自原文」的接地保证。
 */
const ZERO_WIDTH = /[\u200B-\u200D]/g;

export function normalizeQuoteWhitespace(value: string): string {
  // JS 的 \s 覆盖 NBSP、全角空格、U+202F 等全部 Unicode 空白。
  return value.replace(ZERO_WIDTH, "").replace(/\s+/g, " ").trim();
}

/** 引文是否确实出自该段原文（忽略不可见空白差异）。
 *  归一化后为空的引文一律判为不匹配——空串会被 includes 恒真命中，
 *  而空白引用本就没有接地意义（草稿校验同样要求 source_quote 非空白）。 */
export function quoteAppearsInSource(sourceText: string, quote: string): boolean {
  const needle = normalizeQuoteWhitespace(quote);
  if (!needle) return false;
  return normalizeQuoteWhitespace(sourceText).includes(needle);
}

/** Find the exact source span after whitespace-tolerant matching, so stored citations
 * remain usable by readers that require a literal substring of the source block. */
export function exactSourceQuote(sourceText: string, quote: string): string | null {
  const needle = normalizeQuoteWhitespace(quote);
  if (!needle) return null;
  let normalized = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let whitespaceStart = -1;
  let whitespaceEnd = -1;
  for (let index = 0; index < sourceText.length; index++) {
    const char = sourceText[index];
    if (/[\u200B-\u200D]/.test(char)) continue;
    if (/\s/.test(char)) {
      if (whitespaceStart < 0) whitespaceStart = index;
      whitespaceEnd = index + 1;
      continue;
    }
    if (whitespaceStart >= 0 && normalized) {
      normalized += " ";
      starts.push(whitespaceStart);
      ends.push(whitespaceEnd);
    }
    whitespaceStart = whitespaceEnd = -1;
    normalized += char;
    starts.push(index);
    ends.push(index + 1);
  }
  const match = normalized.indexOf(needle);
  return match < 0 ? null : sourceText.slice(starts[match], ends[match + needle.length - 1]);
}
