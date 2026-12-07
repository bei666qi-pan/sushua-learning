import type {PostgresRuntime} from '@/db/postgres/runtime';

export type FlashcardDeckSummary={id:string;workspaceId:string;title:string;createdAt:string;cardCount?:number;dueCount?:number;newCount?:number};
export type DeckListSort='created_desc'|'created_asc';
type Cursor={schemaVersion:1;workspaceId:string;learnerId:string;createdAt:string;id:string;keyword?:string;sort?:DeckListSort};
export function createFlashcardDeckReader(runtime:PostgresRuntime){
  return {async list(actor:{learnerId:string},input:{workspaceId:string;keyword?:string;sort?:DeckListSort;limit?:number;cursor?:string}):Promise<{items:FlashcardDeckSummary[];nextCursor?:string}>{
    if(!uuid(actor?.learnerId)||!uuid(input?.workspaceId))throw new Error('invalid_deck_query');
    const keyword=input.keyword??'',sort=input.sort??'created_desc';
    if([...keyword].length>200||!['created_desc','created_asc'].includes(sort))throw new Error('invalid_deck_query');
    const limit=input.limit??20;if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('invalid_deck_limit');
    const cursor=input.cursor===undefined?undefined:decode(input.cursor,actor.learnerId,input.workspaceId,keyword,sort);
    return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
      const active=(await query<{active:boolean}>('SELECT app_learning_workspace_active($1) AS active',[input.workspaceId])).rows[0]?.active;
      if(!active)throw new Error('flashcard_deck_not_found');
      const ascending=sort==='created_asc';
      const result=await query<{id:string;title:string;created_at:Date;sort_at:string;card_count:number;due_count:number;new_count:number}>(`
        SELECT d.id,d.title,d.created_at,to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_at,
          (SELECT count(*)::int FROM flashcards c WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL) AS card_count,
          (SELECT count(*)::int FROM flashcards c JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$5
            WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL AND c.status='ready' AND s.reps>0 AND s.due<=now()) AS due_count,
          (SELECT count(*)::int FROM flashcards c LEFT JOIN review_states s ON s.workspace_id=c.workspace_id AND s.flashcard_id=c.id AND s.learner_id=$5
            WHERE c.workspace_id=d.workspace_id AND c.deck_id=d.id AND c.deleted_at IS NULL AND c.status='ready' AND c.created_at<=now() AND (s.flashcard_id IS NULL OR s.reps=0)) AS new_count
        FROM flashcard_decks d WHERE d.workspace_id=$1 AND d.deleted_at IS NULL
          AND ($4::text='' OR strpos(lower(d.title),lower($4))>0)
          AND ($2::timestamptz IS NULL OR (d.created_at,d.id)${ascending?'>':'<'}($2::timestamptz,$3::uuid))
        ORDER BY d.created_at ${ascending?'ASC':'DESC'},d.id ${ascending?'ASC':'DESC'} LIMIT $6`,
        [input.workspaceId,cursor?.createdAt??null,cursor?.id??null,keyword,actor.learnerId,limit+1]);
      const rows=result.rows.slice(0,limit),last=rows.at(-1);
      return {items:rows.map(row=>({id:row.id,workspaceId:input.workspaceId,title:row.title,createdAt:row.created_at.toISOString(),
          cardCount:row.card_count,dueCount:row.due_count,newCount:row.new_count})),
        ...(last&&result.rows.length>limit?{nextCursor:Buffer.from(JSON.stringify({schemaVersion:1,workspaceId:input.workspaceId,
          learnerId:actor.learnerId,createdAt:last.sort_at,id:last.id,keyword,sort} satisfies Cursor)).toString('base64url')}:{})};
    });
  }};
}
function decode(text:string,learnerId:string,workspaceId:string,keyword:string,sort:DeckListSort):Cursor{
  try{
    if(typeof text!=='string'||text.length<1||text.length>2048||!/^[A-Za-z0-9_-]+$/.test(text))throw new Error();
    const value=JSON.parse(Buffer.from(text,'base64url').toString('utf8')) as Cursor;
    // 兼容升级前不含 keyword/sort 的旧游标（视为 created_desc + 无关键字）
    const legacy=Object.keys(value).length===5;
    if(!value||value.schemaVersion!==1||value.workspaceId!==workspaceId||value.learnerId!==learnerId||!uuid(value.id)
      ||typeof value.createdAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt)||!Number.isFinite(Date.parse(value.createdAt))
      ||value.createdAt.startsWith('0000-')||new Date(value.createdAt).toISOString()!==value.createdAt.slice(0,23)+'Z')throw new Error();
    if(legacy){if(keyword||sort!=='created_desc')throw new Error();return value;}
    if(Object.keys(value).length!==7||value.keyword!==keyword||value.sort!==sort)throw new Error();
    return value;
  }catch{throw new Error('invalid_deck_cursor');}
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
