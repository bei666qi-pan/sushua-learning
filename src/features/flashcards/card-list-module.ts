import type {PostgresRuntime} from '@/db/postgres/runtime';
import {isUuid} from './validation';

export type FlashcardListItem={id:string;workspaceId:string;deckId:string;versionId:string;version:number;
  type:string;origin:string;status:string;front:string;back:string;createdAt:string;due:string|null;state:number};
type Cursor={schemaVersion:1;workspaceId:string;learnerId:string;deckId:string;keyword:string;createdAt:string;id:string};

export function createFlashcardListReader(runtime:PostgresRuntime){
  return {async list(actor:{learnerId:string},input:{workspaceId:string;deckId:string;keyword?:string;limit?:number;cursor?:string})
    :Promise<{items:FlashcardListItem[];nextCursor?:string}>{
    const keyword=input.keyword??'';
    if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId)||[...keyword].length>200)throw new Error('invalid_card_query');
    const limit=input.limit??20;if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('invalid_card_limit');
    const cursor=input.cursor===undefined?undefined:decode(input.cursor,{workspaceId:input.workspaceId,learnerId:actor.learnerId,deckId:input.deckId,keyword});
    return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
      const active=(await query<{active:boolean}>('SELECT app_learning_workspace_active($1) AS active',[input.workspaceId])).rows[0]?.active;
      if(!active)throw new Error('flashcard_deck_not_found');
      const deck=(await query<{id:string}>('SELECT id FROM flashcard_decks WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL',[input.workspaceId,input.deckId])).rows[0];
      if(!deck)throw new Error('flashcard_deck_not_found');
      const result=await query<{id:string;version_id:string;version:number;type:string;origin:string;status:string;
        front:string;back:string;created_at:Date;sort_at:string;due:Date|null;state:number|null}>(`
        SELECT c.id,v.id AS version_id,v.version,c.type,c.origin,c.status,v.front,v.back,c.created_at,
          to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_at,
          CASE WHEN coalesce(s.reps,0)=0 THEN NULL ELSE s.due END AS due,coalesce(s.state,0) AS state
        FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
        LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$3
        WHERE c.workspace_id=$1 AND c.deck_id=$2 AND c.deleted_at IS NULL
          AND ($4::text='' OR strpos(lower(v.front),lower($4))>0 OR strpos(lower(v.back),lower($4))>0)
          AND ($5::timestamptz IS NULL OR (c.created_at,c.id)<($5::timestamptz,$6::uuid))
        ORDER BY c.created_at DESC,c.id DESC LIMIT $7`,
        [input.workspaceId,input.deckId,actor.learnerId,keyword,cursor?.createdAt??null,cursor?.id??null,limit+1]);
      const rows=result.rows.slice(0,limit),last=rows.at(-1);
      return {items:rows.map(row=>({id:row.id,workspaceId:input.workspaceId,deckId:input.deckId,versionId:row.version_id,version:row.version,
          type:row.type,origin:row.origin,status:row.status,front:row.front,back:row.back,createdAt:row.created_at.toISOString(),
          due:row.due?.toISOString()??null,state:row.state??0})),
        ...(last&&result.rows.length>limit?{nextCursor:Buffer.from(JSON.stringify({schemaVersion:1,workspaceId:input.workspaceId,
          learnerId:actor.learnerId,deckId:input.deckId,keyword,createdAt:last.sort_at,id:last.id} satisfies Cursor)).toString('base64url')}:{})};
    });
  },
  /** 导出用：取卡组内全部活跃卡（上限 5000），按创建时间正序。 */
  async all(actor:{learnerId:string},input:{workspaceId:string;deckId:string}):Promise<FlashcardListItem[]>{
    if(!isUuid(actor?.learnerId)||!isUuid(input?.workspaceId)||!isUuid(input?.deckId))throw new Error('invalid_card_query');
    return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
      const active=(await query<{active:boolean}>('SELECT app_learning_workspace_active($1) AS active',[input.workspaceId])).rows[0]?.active;
      if(!active)throw new Error('flashcard_deck_not_found');
      const deck=(await query<{id:string}>('SELECT id FROM flashcard_decks WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL',[input.workspaceId,input.deckId])).rows[0];
      if(!deck)throw new Error('flashcard_deck_not_found');
      const result=await query<{id:string;version_id:string;version:number;type:string;origin:string;status:string;
        front:string;back:string;created_at:Date}>(`
        SELECT c.id,v.id AS version_id,v.version,c.type,c.origin,c.status,v.front,v.back,c.created_at
        FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
        WHERE c.workspace_id=$1 AND c.deck_id=$2 AND c.deleted_at IS NULL
        ORDER BY c.created_at ASC,c.id ASC LIMIT 5001`,[input.workspaceId,input.deckId]);
      if(result.rows.length>5000)throw new Error('flashcard_export_too_large');
      return result.rows.map(row=>({id:row.id,workspaceId:input.workspaceId,deckId:input.deckId,versionId:row.version_id,version:row.version,
        type:row.type,origin:row.origin,status:row.status,front:row.front,back:row.back,createdAt:row.created_at.toISOString(),due:null,state:0}));
    });
  }};
}
function decode(text:string,scope:{workspaceId:string;learnerId:string;deckId:string;keyword:string}):Cursor{
  try{
    if(typeof text!=='string'||text.length<1||text.length>2048||!/^[A-Za-z0-9_-]+$/.test(text))throw new Error();
    const value=JSON.parse(Buffer.from(text,'base64url').toString('utf8')) as Cursor;
    if(!value||Object.keys(value).length!==7||value.schemaVersion!==1||value.workspaceId!==scope.workspaceId||value.learnerId!==scope.learnerId
      ||value.deckId!==scope.deckId||value.keyword!==scope.keyword||!isUuid(value.id)
      ||typeof value.createdAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt)||!Number.isFinite(Date.parse(value.createdAt)))throw new Error();
    return value;
  }catch{throw new Error('invalid_card_cursor');}
}
