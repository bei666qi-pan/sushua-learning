import type { ModelCallOptions } from '../ai/model-provider';

const REVIEW_CONCURRENCY = 4;

export type AnswerQualityStatus = 'agreed' | 'disagreed' | 'manual_review_required';

export type AnswerQualitySummary = {
  agreed: number;
  disagreed: number;
  manualReviewRequired: number;
  disagreedVersionIds: string[];
  items: Array<{ versionId: string; status: AnswerQualityStatus }>;
};

export function summarizeAnswerQuality(items: Array<{ versionId: string; status: AnswerQualityStatus }>): AnswerQualitySummary {
  return {
    agreed: items.filter(item => item.status === 'agreed').length,
    disagreed: items.filter(item => item.status === 'disagreed').length,
    manualReviewRequired: items.filter(item => item.status === 'manual_review_required').length,
    disagreedVersionIds: items.filter(item => item.status === 'disagreed').map(item => item.versionId),
    items,
  };
}

export async function reviewAnswerDrafts(input: {
  items: Array<{ versionId: string; draft: unknown }>;
  checkAnswer: (draft: unknown, options?: ModelCallOptions) => Promise<{ status: AnswerQualityStatus }>;
  signal?: AbortSignal;
}): Promise<Array<{ versionId: string; status: AnswerQualityStatus }>> {
  const results: Array<{ versionId: string; status: AnswerQualityStatus } | undefined> = input.items.map(() => undefined);
  let cursor = 0;
  const run = async () => {
    while (cursor < input.items.length) {
      const index = cursor++;
      const item = input.items[index];
      input.signal?.throwIfAborted();
      results[index] = { versionId: item.versionId, status: (await input.checkAnswer(item.draft, { signal: input.signal })).status };
    }
  };
  await Promise.all(Array.from({ length: Math.min(REVIEW_CONCURRENCY, input.items.length) }, () => run()));
  return results.filter((item): item is { versionId: string; status: AnswerQualityStatus } => item !== undefined);
}
