import { notFound } from "next/navigation";
import { SourceReviewPanel } from "@/features/documents/source-review-panel";
import { isFeatureEnabled } from "@/lib/feature-flags";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const dynamic = "force-dynamic";

export default async function SourceReviewPage({ params, searchParams }: { params: Promise<{ documentVersionId: string }>; searchParams: Promise<{ block?: string }> }) {
  if (!isFeatureEnabled("source_review")) notFound();
  const [{ documentVersionId }, { block }] = await Promise.all([params, searchParams]);
  if (!UUID_V7.test(documentVersionId) || (block !== undefined && !UUID_V7.test(block))) notFound();
  return <SourceReviewPanel key={`${documentVersionId}:${block ?? ''}`} documentVersionId={documentVersionId} initialBlockId={block} />;
}
