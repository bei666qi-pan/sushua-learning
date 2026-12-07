import type {PostgresRuntime} from '@/db/postgres/runtime';

export type FlashcardVersionView={cardId:string;versionId:string;workspaceId:string;deckId:string;front:string;back:string;
 currentVersionId?:string;version:number;origin:'ai'|'user';status:'draft'|'ready'|'suspended';canConfirm:boolean;
 sources:Array<{blockId:string;documentVersionId:string;quote:string;sourceHash:string;pageNumber:number;bbox:unknown;available:boolean}>};

export function createFlashcardVersionReader(runtime:PostgresRuntime){
 return {async read(actor:{learnerId:string},input:{workspaceId:string;versionId:string}):Promise<FlashcardVersionView|undefined>{
  if(![actor?.learnerId,input?.workspaceId,input?.versionId].every(uuid))throw new Error('invalid_card_version_query');
  return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
   const row=(await query<FlashcardVersionView>(`SELECT c.id AS "cardId",v.id AS "versionId",c.workspace_id AS "workspaceId",c.deck_id AS "deckId",
    v.front,v.back,v.version,c.current_version_id AS "currentVersionId",c.origin,c.status,
    (c.origin='ai' AND c.status='draft' AND c.current_version_id=v.id AND m.role IN ('owner','editor')) AS "canConfirm",
    coalesce((SELECT jsonb_agg(jsonb_build_object('blockId',s.block_id,'documentVersionId',s.document_version_id,'quote',s.source_quote,
     'sourceHash',s.source_hash,'pageNumber',p.page_number,'bbox',b.bbox,'available',
     b.deleted_at IS NULL AND doc.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash) ORDER BY p.page_number,b.reading_order,b.id)
     FROM flashcard_sources s JOIN blocks b ON b.id=s.block_id AND b.workspace_id=s.workspace_id
     JOIN pages p ON p.id=b.page_id AND p.workspace_id=b.workspace_id
     JOIN document_versions dv ON dv.id=s.document_version_id AND dv.workspace_id=s.workspace_id
     JOIN documents doc ON doc.id=dv.document_id AND doc.workspace_id=dv.workspace_id
     WHERE s.flashcard_version_id=v.id AND s.workspace_id=v.workspace_id),'[]'::jsonb) AS sources
    FROM flashcard_versions v JOIN flashcards c ON c.id=v.flashcard_id AND c.workspace_id=v.workspace_id
    JOIN flashcard_decks d ON d.id=c.deck_id AND d.workspace_id=c.workspace_id
    JOIN workspaces ws ON ws.id=c.workspace_id JOIN workspace_members m ON m.workspace_id=ws.id AND m.learner_id=$3
    WHERE v.id=$1 AND v.workspace_id=$2 AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND ws.deleted_at IS NULL`,
    [input.versionId,input.workspaceId,actor.learnerId])).rows[0];
   if(!row)return undefined;
   return {...row,canConfirm:row.canConfirm&&row.sources.length>0&&row.sources.every(s=>s.available)};
  });
 }};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
