import type { PostgresRuntime } from "@/db/postgres/runtime";
import type { ObjectMetadata, ObjectRef, StorageAdapter } from "@/features/storage/storage";

const SOURCE_URL_TTL_SECONDS = 5 * 60;
const MAX_SOURCE_QUOTE_CHARS = 1_000;

type SourceActor = { learnerId: string; userId?: string };
export type SourceStorage = Pick<StorageAdapter, "stat" | "createReadUrl">;
type BlockLocationRow = {
  workspace_id: string;
  block_id: string;
  block_type: string;
  block_text: string | null;
  block_markdown: string | null;
  bbox: [number, number, number, number];
  confidence: number;
  source_hash: string;
  source_start_ms: number | null;
  source_end_ms: number | null;
  page_id: string;
  document_version_id: string;
  page_number: number;
  width: number;
  height: number;
  document_id: string;
  rendered_image_key?: string | null;
};
export type SourceAssetRow = {
  original_retention_state?: string;
  object_key: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  scan_status: "clean" | "pending" | "infected" | "failed";
};

export type BlockSourceLocation = {
  block: {
    id: string;
    blockType: string;
    bbox: [number, number, number, number];
    confidence: number;
    sourceHash: string;
    sourceTimeRangeMs?: [number, number];
  };
  page: {
    id: string;
    documentVersionId: string;
    pageNumber: number;
    width: number;
    height: number;
  };
  documentVersion: { id: string; documentId: string };
  sourceQuote: string;
  sourceUrl: string;
  originalAvailable?: boolean;
  sourceMimeType?: string;
  previewImageUrl?: string;
  sourceUrlExpiresInSeconds: number;
};

/**
 * Resolves a source location through one small seam: RLS authorizes the Block
 * before this Module touches object storage, then object metadata is checked
 * before a bounded read URL is issued.
 */
export function createBlockSourceModule(runtime: PostgresRuntime, storage: SourceStorage) {
  return {
    async getSource(actor: SourceActor, blockId: string): Promise<BlockSourceLocation> {
      assertUuidV7(actor.learnerId, "invalid_source_learner");
      assertUuidV7(blockId, "invalid_block_id");
      const location = await runtime.withTenant(actor, async ({ query }) => {
        const block = await query<BlockLocationRow>(
          `SELECT b.workspace_id, b.id AS block_id, b.block_type, b.text AS block_text, b.markdown AS block_markdown,
                  b.bbox, b.confidence, b.source_hash, b.source_start_ms, b.source_end_ms,
                  p.id AS page_id, p.document_version_id, p.page_number, p.width, p.height,
                  coalesce(b.image_object_key,p.rendered_image_key) AS rendered_image_key,
                  dv.document_id
             FROM blocks b
             JOIN pages p
               ON p.id = b.page_id
              AND p.workspace_id = b.workspace_id
              AND p.document_version_id = b.document_version_id
             JOIN document_versions dv
               ON dv.id = b.document_version_id
              AND dv.workspace_id = b.workspace_id
             JOIN documents d
               ON d.id = dv.document_id
              AND d.workspace_id = b.workspace_id
            WHERE b.id = $1
              AND b.deleted_at IS NULL
              AND d.deleted_at IS NULL`,
          [blockId],
        );
        const blockRow = block.rows[0];
        if (!blockRow) throw new Error("block_not_found");
        const assets = await query<SourceAssetRow>(
          `SELECT object_key, mime_type, size_bytes, sha256, scan_status, original_retention_state
             FROM source_assets
            WHERE workspace_id = $1
              AND document_version_id = $2
              AND kind = 'original'
            ORDER BY created_at ASC, id ASC
            LIMIT 2`,
          [blockRow.workspace_id, blockRow.document_version_id],
        );
        if (assets.rows.length !== 1 || assets.rows[0].scan_status !== "clean") {
          throw new Error("source_asset_unavailable");
        }
        return { block: blockRow, asset: assets.rows[0] };
      });

      const originalAvailable=!['purging','purged'].includes(location.asset.original_retention_state??'retained');
      let sourceUrl = '';
      if(originalAvailable){
        sourceUrl = await verifiedSourceUrl(storage, location.asset, SOURCE_URL_TTL_SECONDS);
      }
      let previewImageUrl:string|undefined;
      const imageKey=location.block.rendered_image_key;
      const visualPrefix=`tenant/${location.block.workspace_id}/${location.block.document_id}/${location.block.document_version_id}/visual/`;
      if(imageKey?.startsWith(visualPrefix)&&/^[a-f0-9]{64}\.png$/.test(imageKey.slice(visualPrefix.length))){
        previewImageUrl=await storage.createReadUrl({key:imageKey},SOURCE_URL_TTL_SECONDS);
      }
      return {
        ...(!originalAvailable?{originalAvailable:false}:{}),
        ...(previewImageUrl?{previewImageUrl}:{}),
        block: {
          id: location.block.block_id,
          blockType: location.block.block_type,
          bbox: location.block.bbox,
          confidence: location.block.confidence,
          sourceHash: location.block.source_hash,
          ...(location.block.source_start_ms !== null && location.block.source_end_ms !== null
            ? { sourceTimeRangeMs: [location.block.source_start_ms, location.block.source_end_ms] as [number, number] }
            : {}),
        },
        page: {
          id: location.block.page_id,
          documentVersionId: location.block.document_version_id,
          pageNumber: location.block.page_number,
          width: location.block.width,
          height: location.block.height,
        },
        documentVersion: {
          id: location.block.document_version_id,
          documentId: location.block.document_id,
        },
        sourceQuote: truncateQuote(location.block.block_text ?? location.block.block_markdown ?? ""),
        sourceUrl,
        sourceMimeType: location.asset.mime_type,
        sourceUrlExpiresInSeconds: SOURCE_URL_TTL_SECONDS,
      };
    },
  };
}

/** The same metadata and retention checks apply wherever an original is read. */
export async function verifiedSourceUrl(storage: SourceStorage, asset: SourceAssetRow, ttlSeconds: number): Promise<string> {
  if (asset.scan_status !== "clean" || ['purging','purged'].includes(asset.original_retention_state ?? 'retained')) {
    throw new Error("source_asset_unavailable");
  }
  const ref: ObjectRef = { key: asset.object_key };
  if (!await safeStat(storage, ref, asset)) throw new Error("source_asset_unavailable");
  try {
    return await storage.createReadUrl(ref, ttlSeconds);
  } catch {
    throw new Error("source_asset_unavailable");
  }
}

async function safeStat(storage: SourceStorage, ref: ObjectRef, asset: SourceAssetRow): Promise<ObjectMetadata | undefined> {
  try {
    const metadata = await storage.stat(ref);
    const sizeBytes = Number(asset.size_bytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1
      || metadata.ref.key !== ref.key
      || metadata.sizeBytes !== sizeBytes
      || metadata.sha256 !== asset.sha256
      || metadata.mimeType !== asset.mime_type) {
      return undefined;
    }
    return metadata;
  } catch {
    return undefined;
  }
}

function truncateQuote(value: string): string {
  return Array.from(value).slice(0, MAX_SOURCE_QUOTE_CHARS).join("");
}

function assertUuidV7(value: string, code: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(code);
  }
}
