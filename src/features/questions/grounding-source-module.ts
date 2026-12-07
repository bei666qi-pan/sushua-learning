import type {TaskFocus} from '../learning/table-task-focus';
import type {ScopedQuestionTypes} from './generation-question-types';
import type { PostgresRuntime } from "@/db/postgres/runtime";

type Actor = { learnerId: string; workspaceId: string };

export type GenerationItem = {id:string;chunkId:string;angle:string;ordinal:number;focus?:TaskFocus;questionTypes?:ScopedQuestionTypes};

export type GroundingSource = {
  uncertainTerms?: string[];
  visualEvidence?: import("../documents/image-evidence").ImageEvidence;
  /** Hydrated only inside the worker, never persisted with the plan. */
  imageData?: string;
  sourceRepresentation?: "text" | "markdown";
  chunkId?: string;
  generationItems?: GenerationItem[];
  documentVersionId: string;
  pageId: string;
  blockId: string;
  bbox: [number, number, number, number];
  sourceQuote: string;
  sourceHash: string;
};

export type GroundingSourceRequest = {
  documentVersionId: string;
  maxCharacters: number;
  blockIds?: string[];
};

type SourceRow = {
  document_version_id: string;
  page_id: string;
  block_id: string;
  bbox: unknown;
  source_quote: string;
  source_hash: string;
};

/** 纯图片占位块：整块只是一张内嵌图的 markdown 占位（常为 base64 data URI）。 */
const IMAGE_ONLY_BLOCK = /^\s*(?:!\[[^\]]*\]\([^)]*\)\s*)+$/;

/**
 * The retrieval seam used before a private model call. It accepts only a
 * Workspace-scoped DocumentVersion and returns the smallest ordered source
 * excerpts that fit the requested context budget.
 */
export function createGroundingSourceModule(runtime: PostgresRuntime) {
  return {
    async getSources(actor: Actor, request: GroundingSourceRequest): Promise<GroundingSource[]> {
      validate(actor, request);
      return runtime.withTenant(actor, async ({ query }) => {
        const parameters: unknown[] = [actor.workspaceId, request.documentVersionId];
        let blockPredicate = "";
        if (request.blockIds) {
          parameters.push(request.blockIds);
          blockPredicate = " AND b.id = ANY($3::uuid[])";
        }
        const rows = await query<SourceRow>(
          `SELECT b.document_version_id,b.page_id,b.id AS block_id,b.bbox,
                  COALESCE(NULLIF(b.text,''),NULLIF(b.markdown,'')) AS source_quote,b.source_hash
             FROM blocks b
             JOIN pages p ON p.id=b.page_id AND p.workspace_id=b.workspace_id AND p.document_version_id=b.document_version_id
            WHERE b.workspace_id=$1
              AND b.document_version_id=$2
              AND b.deleted_at IS NULL
              AND COALESCE(NULLIF(b.text,''),NULLIF(b.markdown,'')) IS NOT NULL${blockPredicate}
            ORDER BY p.page_number ASC,b.reading_order ASC,b.id ASC`,
          parameters,
        );
        return packRows(rows.rows, request.maxCharacters);
      });
    },
  };
}

function validate(actor: Actor, request: GroundingSourceRequest) {
  if (!uuidV7(actor.learnerId)) throw new Error("invalid_grounding_learner");
  if (!uuidV7(actor.workspaceId)) throw new Error("invalid_grounding_workspace");
  if (!uuidV7(request.documentVersionId)) throw new Error("invalid_grounding_document_version");
  if (!Number.isSafeInteger(request.maxCharacters) || request.maxCharacters < 1 || request.maxCharacters > 20_000) throw new Error("invalid_grounding_max_characters");
  if (request.blockIds !== undefined) {
    if (!Array.isArray(request.blockIds) || !request.blockIds.length || request.blockIds.length > 100 || request.blockIds.some((id) => !uuidV7(id)) || new Set(request.blockIds).size !== request.blockIds.length) {
      throw new Error("invalid_grounding_block_ids");
    }
  }
}

function packRows(rows: SourceRow[], maxCharacters: number): GroundingSource[] {
  const sources: GroundingSource[] = [];
  let remaining = maxCharacters;
  for (const row of rows) {
    if (!remaining) break;
    const sourceQuote = row.source_quote.trim();
    const bbox = normalizedBox(row.bbox);
    // 纯图片占位块（如 docx 内嵌图转成的 data URI）没有可引用文本，
    // 还会吃掉整个字符预算挤掉真实文本，这里直接跳过。
    if (IMAGE_ONLY_BLOCK.test(sourceQuote)) continue;
    if (!sourceQuote || !bbox || !uuidV7(row.document_version_id) || !uuidV7(row.page_id) || !uuidV7(row.block_id) || !/^[0-9a-f]{64}$/.test(row.source_hash)) {
      throw new Error("invalid_grounding_source_row");
    }
    const excerpt = sourceQuote.length <= remaining ? sourceQuote : sourceQuote.slice(0, remaining);
    if (!excerpt.trim()) continue;
    sources.push({
      documentVersionId: row.document_version_id,
      pageId: row.page_id,
      blockId: row.block_id,
      bbox,
      sourceQuote: excerpt,
      sourceHash: row.source_hash,
    });
    remaining -= excerpt.length;
  }
  return sources;
}

function normalizedBox(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  const [x, y, width, height] = value as [number, number, number, number];
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1 ? [x, y, width, height] : null;
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
