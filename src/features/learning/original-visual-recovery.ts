import {createHash} from 'node:crypto';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {s3EndpointConfig} from '@/features/storage/endpoint-config';
import {createS3SourceObjectReader} from '@/features/storage/s3-source-object-reader';
import {createS3IrWriter} from '@/features/storage/s3-ir-writer';
import {readOcrObject} from '@/features/documents/enhanced-ocr/object';
import {analyzePdfPages} from '@/features/documents/pdf-page-analysis';
import {savePdfVisuals,type PdfVisualPage} from '@/features/documents/pdf-visuals';

/** Explicit recovery only. Authorization and the original digest are checked
 * before reading pixels. This uses PDF rendering, never local OCR or models. */
export async function recoverOriginalVisuals(runtime:PostgresRuntime,actor:{workspaceId:string;learnerId:string},documentVersionId:string,signal:AbortSignal):Promise<PdfVisualPage[]|undefined>{
 const asset=await runtime.withTenant(actor,async tx=>(await tx.query<{document_id:string;object_key:string;sha256:string;size_bytes:number;mime_type:string}>(`SELECT dv.document_id,a.object_key,a.sha256,a.size_bytes,a.mime_type FROM document_versions dv JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL JOIN source_assets a ON a.document_version_id=dv.id AND a.kind='original' AND a.scan_status='clean' AND a.original_retention_state='retained' JOIN workspace_members m ON m.workspace_id=dv.workspace_id AND m.learner_id=$2 AND m.role IN ('owner','editor') WHERE dv.id=$1 AND dv.workspace_id=$3 AND dv.status='ready'`,[documentVersionId,actor.learnerId,actor.workspaceId])).rows[0]);
 if(!asset||asset.mime_type!=='application/pdf')return;
 const config={bucket:process.env.S3_BUCKET!,clientConfig:{region:process.env.S3_REGION,...s3EndpointConfig(process.env),credentials:{accessKeyId:process.env.S3_ACCESS_KEY_ID!,secretAccessKey:process.env.S3_SECRET_ACCESS_KEY!}}};
 const bytes=await readOcrObject(createS3SourceObjectReader(config),asset.object_key,signal);
 if(bytes.length!==Number(asset.size_bytes)||createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw Error('original_source_changed');
 const pages=await analyzePdfPages(bytes,signal);
 return savePdfVisuals(bytes,pages,`tenant/${actor.workspaceId}/${asset.document_id}/${documentVersionId}/`,createS3IrWriter(config),signal);
}
