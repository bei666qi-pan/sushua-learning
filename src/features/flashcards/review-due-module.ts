import {createHash} from 'node:crypto';
import {resolveReviewScope,reviewRangesJson,reviewSourceFilter} from '../courses/learning-content-store';
import type {ReviewScope} from '../courses/review-scope';
import type {PostgresRuntime} from '@/db/postgres/runtime';

type Input={scope?:ReviewScope;workspaceId:string;flashcardId?:string;deckId?:string;queue:'due'|'new';asOf:string;limit?:number;cursor?:string};
export type DueReview={workspaceId:string;flashcardId:string;flashcardVersionId:string;deckId:string;type:string;
  front:string;back:string;cloze:unknown;formulaLatex:string|null;revision:number;due:string|null;state:number;
  sourceRefs:Array<{blockId:string;documentVersionId:string;sourceHash:string}>};
type Scope={learnerId:string;workspaceId:string;deckId:string|null;queue:'due'|'new';asOf:string;contentScope?:ReviewScope;rangeKey?:string};
type Cursor={schemaVersion:1;scope:Scope;sortAt:string;cardId:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function createReviewDueModule(runtime:PostgresRuntime){
  return {async list(actor:{learnerId:string},input:Input):Promise<{items:DueReview[];nextCursor?:string;asOf:string;scope?:ReviewScope;workspaceIds?:string[];returnHref?:string}>{
    if(!input||![actor.learnerId,input.workspaceId,...(input.deckId?[input.deckId]:[]),...(input.flashcardId?[input.flashcardId]:[])].every(id=>typeof id==='string'&&uuid.test(id))
      ||!!input.flashcardId&&!!input.cursor||!['due','new'].includes(input.queue))throw new Error('invalid_review_query');
    if(typeof input.asOf!=='string'||!Number.isFinite(Date.parse(input.asOf))||new Date(input.asOf).toISOString()!==input.asOf)throw new Error('invalid_review_query');
    const limit=input.limit??20;if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('invalid_review_limit');
    const scope:Scope={learnerId:actor.learnerId,workspaceId:input.workspaceId,deckId:input.deckId??null,queue:input.queue,asOf:input.asOf};
    return runtime.withTenant(input.scope?actor:{...actor,workspaceId:input.workspaceId},async tx=>{
      const {query}=tx;
      const active=(await query<{active:boolean}>('SELECT app_learning_workspace_active($1) AS active',[input.workspaceId])).rows[0]?.active;
      if(!active)throw new Error('review_workspace_not_found');
      if(input.scope&&input.scope.courseId!==input.workspaceId)throw Error('invalid_review_query');
      const resolved=input.scope?await resolveReviewScope(tx,actor.learnerId,input.scope):undefined;
      const ranges=resolved?reviewRangesJson(resolved.ranges):undefined;
      if(resolved){scope.contentScope=input.scope;scope.rangeKey=createHash('sha256').update(ranges!).digest('hex');}
      const cursor=input.cursor===undefined?undefined:decode(input.cursor,scope);
      const order=input.queue==='due'?'s.due':'c.created_at';
      const eligibility=input.queue==='due'?'s.reps>0 AND s.due<=$3':'(s.flashcard_id IS NULL OR s.reps=0) AND c.created_at<=$3';
      const result=await query<{
        workspace_id:string;id:string;version_id:string;deck_id:string;type:string;front:string;back:string;cloze:unknown;formula_latex:string|null;
        revision:number;due:Date|null;state:number;sort_at:string;source_refs:DueReview['sourceRefs'];
      }>(`SELECT c.workspace_id,c.id,v.id AS version_id,c.deck_id,c.type,v.front,v.back,v.cloze,v.formula_latex,
          coalesce(s.revision,0) AS revision,CASE WHEN coalesce(s.reps,0)=0 THEN NULL ELSE s.due END AS due,
          coalesce(s.state,0) AS state,${order}::text AS sort_at,
          coalesce((SELECT jsonb_agg(jsonb_build_object('blockId',f.block_id,'documentVersionId',f.document_version_id,'sourceHash',f.source_hash) ORDER BY f.block_id)
            FROM flashcard_sources f WHERE f.workspace_id=c.workspace_id AND f.flashcard_version_id=v.id),'[]'::jsonb) AS source_refs
        FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
        LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$2
        WHERE c.workspace_id=ANY($1::uuid[]) AND c.status='ready' AND c.deleted_at IS NULL
          ${resolved?`AND ${reviewSourceFilter('c.workspace_id','v.id','flashcard_sources','$9')}`:''}
          AND ($8::uuid IS NULL OR c.id=$8) AND ($4::uuid IS NULL OR c.deck_id=$4) AND ${eligibility}
          AND ($5::timestamptz IS NULL OR (${order},c.id)>($5::timestamptz,$6::uuid))
        ORDER BY ${order},c.id LIMIT $7`,
        [resolved?resolved.ranges.map(item=>item.workspaceId):[input.workspaceId],actor.learnerId,input.asOf,input.deckId??null,cursor?.sortAt??null,cursor?.cardId??null,limit+1,input.flashcardId??null,...(resolved?[ranges]:[])]);
      const rows=result.rows.slice(0,limit),last=rows.at(-1);
      return {asOf:input.asOf,...(resolved?{scope:input.scope,workspaceIds:resolved.ranges.map(item=>item.workspaceId),returnHref:(resolved.contents.find(item=>item.id===input.scope?.contentId)?.href??`/courses/${input.workspaceId}?tab=cards`)+(input.scope?.sectionId?`&section=${input.scope.sectionId}`:'')}:{}),items:rows.map(row=>({workspaceId:row.workspace_id??input.workspaceId,flashcardId:row.id,flashcardVersionId:row.version_id,
        deckId:row.deck_id,type:row.type,front:row.front,back:row.back,cloze:row.cloze,formulaLatex:row.formula_latex,
        revision:row.revision,due:row.due?.toISOString()??null,state:row.state,sourceRefs:row.source_refs})),
        ...(result.rows.length>limit&&last?{nextCursor:Buffer.from(JSON.stringify({schemaVersion:1,scope,sortAt:last.sort_at,cardId:last.id} satisfies Cursor)).toString('base64url')}:{})};
    });
  }};
}
function decode(text:string,scope:Scope):Cursor{
  try{
    if(typeof text!=='string'||text.length>2048||!text.length||!/^[A-Za-z0-9_-]+$/.test(text))throw new Error();
    const cursor=JSON.parse(Buffer.from(text,'base64url').toString('utf8')) as Cursor;
    if(cursor.schemaVersion!==1||!cursor.scope||Object.keys(cursor).length!==4||Object.keys(cursor.scope).length!==Object.keys(scope).length
      ||Object.entries(scope).some(([key,value])=>JSON.stringify(cursor.scope[key as keyof Scope])!==JSON.stringify(value))
      ||typeof cursor.cardId!=='string'||!uuid.test(cursor.cardId)||typeof cursor.sortAt!=='string'||cursor.sortAt.length>64
      ||!Number.isFinite(Date.parse(cursor.sortAt)))throw new Error();
    return cursor;
  }catch{throw new Error('invalid_review_cursor');}
}
