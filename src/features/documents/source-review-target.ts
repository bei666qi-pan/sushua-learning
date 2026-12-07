import type { SourceReviewLocation } from './source-review-client';

export async function resolveSourceReviewTarget(input: {
  documentVersionId: string; blockId: string;
  getBlockSource(blockId: string): Promise<SourceReviewLocation>;
}) {
  const location = await input.getBlockSource(input.blockId);
  if (location.block.id !== input.blockId || location.documentVersion.id !== input.documentVersionId
    || location.page.documentVersionId !== input.documentVersionId) throw new Error('source_target_mismatch');
  return location;
}
