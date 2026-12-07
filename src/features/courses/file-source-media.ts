import type {TenantTransaction} from '@/db/postgres/runtime';
import type {SourceAssetRow} from '@/features/documents/block-source-module';

/** Called only after the course and session have been authorized. */
export async function findFileSourceMedia(tx:TenantTransaction, workspaceId:string, documentVersionId:string):Promise<SourceAssetRow|undefined>{
 const rows=(await tx.query<SourceAssetRow&{upload_state:string|null;scanned_sha256:string|null}>(`SELECT a.object_key,a.mime_type,a.size_bytes,a.sha256,a.scan_status,a.original_retention_state,a.upload_state,a.scanned_sha256
   FROM source_assets a
   JOIN document_versions v ON v.id=a.document_version_id AND v.workspace_id=a.workspace_id
   JOIN documents d ON d.id=v.document_id AND d.workspace_id=v.workspace_id
   WHERE a.workspace_id=$1 AND a.document_version_id=$2 AND a.kind='original' AND d.deleted_at IS NULL
   ORDER BY a.created_at,a.id LIMIT 2`,[workspaceId,documentVersionId])).rows;
 const asset=rows[0];
 return rows.length===1&&asset.upload_state==='uploaded'&&asset.scan_status==='clean'&&asset.scanned_sha256===asset.sha256&&asset.original_retention_state==='retained'&&/^(audio|video)\//.test(asset.mime_type)?asset:undefined;
}
