import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {QuestionSource} from './question-read-module';

export type VariantParent={workspaceId:string;parentQuestionId:string;parentVersionId:string;parentDifficulty:number;conceptIds:string[];type:string;stem:string;options:unknown;answer:unknown;sources:QuestionSource[]};

/** One statement captures an authorized immutable parent version and its concepts. */
export function createVariantParentModule(runtime:PostgresRuntime) {
  return {async load(actor:{learnerId:string},versionId:string):Promise<VariantParent> {
    if(!uuid(actor.learnerId)||!uuid(versionId)) throw new Error('invalid_variant_parent_request');
    return runtime.withTenant(actor,async({query})=>{
      const result=await query<{workspace_id:string;question_id:string;version_id:string;difficulty:number;concept_ids:string[];type:string;stem:string;options:unknown;answer:unknown;sources:(QuestionSource & {valid:boolean})[]}>(`
        SELECT q.workspace_id,q.id AS question_id,v.id AS version_id,v.difficulty,q.type,v.stem,v.options,v.answer,
          ARRAY(SELECT qc.concept_id FROM question_concepts qc JOIN concepts c ON c.id=qc.concept_id AND c.workspace_id=qc.workspace_id
                WHERE qc.workspace_id=q.workspace_id AND qc.question_version_id=v.id ORDER BY qc.concept_id) AS concept_ids,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'documentVersionId',s.document_version_id,'pageId',s.page_id,'blockId',s.block_id,'bbox',s.bbox,
            'sourceRepresentation',s.source_representation,'sourceQuote',s.source_quote,'sourceHash',s.source_hash,'relation',s.relation,
            'valid',b.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.status='ready'
              AND b.source_hash=s.source_hash AND strpos(sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation),s.source_quote)>0
              AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric
              AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
              AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
              AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric)
            ORDER BY s.block_id,s.relation)
            FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.workspace_id=s.workspace_id
            JOIN document_versions dv ON dv.id=s.document_version_id AND dv.workspace_id=s.workspace_id
            JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id
            WHERE s.question_version_id=v.id AND s.workspace_id=q.workspace_id),'[]'::jsonb) AS sources
        FROM question_versions v JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id
        JOIN workspaces w ON w.id=q.workspace_id AND w.deleted_at IS NULL
        JOIN workspace_members m ON m.workspace_id=q.workspace_id AND m.learner_id=$2 AND m.role IN ('owner','editor')
        WHERE v.id=$1 AND q.status='ready'`,[versionId,actor.learnerId]);
      const row=result.rows[0];
      if(!row) throw new Error('variant_parent_not_found');
      if(!row.concept_ids.length) throw new Error('variant_parent_concepts_required');
      if(row.sources.some(source=>source.valid!==true) || !row.sources.some(source=>source.relation==='supports_stem')
        || !row.sources.some(source=>source.relation==='supports_answer')) throw new Error('variant_parent_sources_required');
      return {workspaceId:row.workspace_id,parentQuestionId:row.question_id,parentVersionId:row.version_id,parentDifficulty:row.difficulty,
        conceptIds:row.concept_ids,type:row.type,stem:row.stem,options:row.options,answer:row.answer,
        sources:row.sources.map(source=>({documentVersionId:source.documentVersionId,pageId:source.pageId,blockId:source.blockId,
          ...(source.sourceRepresentation?{sourceRepresentation:source.sourceRepresentation}:{}),bbox:source.bbox,sourceQuote:source.sourceQuote,sourceHash:source.sourceHash,relation:source.relation}))};
    });
  }};
}
function uuid(value:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
