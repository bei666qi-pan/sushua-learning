/**
 * OCR 页区间分层抽样（设计 §2.2）。
 *
 * 硬约束：
 *  - OCR 是兜底；确需 OCR 且「需要 OCR 的页」超过上限时，只 OCR 上限页数。
 *  - 抽样对象是「需要 OCR 的页」集合，不是总页数（禁止从总页数盲抽）。
 *  - 按页码顺序切成 K 个连续区间（strata），区间内均匀取样，覆盖文档首/中/尾。
 *  - 禁止语义分层（不按章节/主题重要性挑页；语义价值判断在 Chunk 层的 QVS 做）。
 *  - 确定性：同一输入永远得到同一样本，可复现。
 */

/** OCR 抽样硬上限（设计 §10）。 */
export const OCR_MAX_PAGES = 80;
/** 页区间分层数（设计 §10）。 */
export const OCR_SAMPLE_STRATA = 8;

/** 在有序列表内均匀取 n 个位置（首尾必含），确定性。 */
function pickEven<T>(items: readonly T[], n: number): T[] {
  if (n <= 0 || !items.length) return [];
  if (items.length <= n) return [...items];
  if (n === 1) return [items[0]];
  const out: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < n; i += 1) {
    const idx = Math.round((i * (items.length - 1)) / (n - 1));
    if (seen.has(idx)) continue;
    seen.add(idx);
    out.push(items[idx]);
  }
  for (let i = 0; i < items.length && out.length < n; i += 1) {
    if (!seen.has(i)) {
      seen.add(i);
      out.push(items[i]);
    }
  }
  return out;
}

/**
 * 从「需要 OCR 的页」中做页区间分层抽样，最多返回 maxPages 个页码（升序、去重）。
 * 当 needed 数量不超过 maxPages 时原样返回全部。
 */
export function sampleOcrPages(
  neededPages: readonly number[],
  maxPages: number = OCR_MAX_PAGES,
  strata: number = OCR_SAMPLE_STRATA,
): number[] {
  const pages = [...new Set(neededPages.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b);
  if (!pages.length) return [];
  const budget = Math.max(0, Math.min(OCR_MAX_PAGES, Number.isFinite(maxPages) ? Math.floor(maxPages) : 0));
  if (budget <= 0) return [];
  if (pages.length <= budget) return pages;

  const k = Math.max(1, Math.min(Number.isFinite(strata) ? Math.floor(strata) : OCR_SAMPLE_STRATA, pages.length));
  const width = (pages[pages.length - 1] - pages[0] + 1) / k;
  const intervals: number[][] = Array.from({length:k},()=>[]);
  for (const page of pages) intervals[Math.min(k-1,Math.floor((page-pages[0])/width))].push(page);
  const groups = intervals.filter(group=>group.length);
  if (!groups.length) return pickEven(pages, budget);

  // 配额：尽量均分（最大余数法），再按各组可用量封顶，缺口轮转顺延给仍有余量的组。
  const quota = groups.map(() => 0);
  const base = Math.floor(budget / groups.length);
  let remainder = budget - base * groups.length;
  for (let i = 0; i < groups.length; i += 1) {
    quota[i] = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
  }
  for (let i = 0; i < groups.length; i += 1) quota[i] = Math.min(quota[i], groups[i].length);

  let spare = budget - quota.reduce((n, q) => n + q, 0);
  while (spare > 0) {
    let progressed = false;
    for (let i = 0; i < groups.length && spare > 0; i += 1) {
      if (quota[i] < groups[i].length) {
        quota[i] += 1;
        spare -= 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  const selected = new Set<number>();
  for (let i = 0; i < groups.length; i += 1) {
    for (const page of pickEven(groups[i], quota[i])) selected.add(page);
  }
  return [...selected].sort((a, b) => a - b);
}
