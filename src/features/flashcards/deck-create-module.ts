import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';

type Deck={id:string;workspaceId:string;title:string;createdAt:string};
type Result={status:'created'|'replayed';deck:Deck};
type Rejection={status:'rejected';reason:'title_conflict'};
export class CommittedDeckTitleConflict extends Error {
  constructor(){super('flashcard_deck_title_conflict');}
}
export function createFlashcardDeckModule(runtime:PostgresRuntime){
  return {async create(actor:{learnerId:string},input:{workspaceId:string;title:string;clientKey:string}):Promise<Result>{
    const title=typeof input?.title==='string'?input.title.trim():'';
    if(!uuid(actor?.learnerId)||!uuid(input?.workspaceId)||!title||[...title].length>200||/[\u0000-\u001f\u007f]/.test(title)
      ||typeof input.clientKey!=='string'||!input.clientKey.trim()||input.clientKey.trim()!==input.clientKey||input.clientKey.length>200)throw new Error('invalid_flashcard_deck_request');
    const outcome=await runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query}):Promise<Result|Rejection>=>{
      const result=(await query<{result:Result|Rejection}>('SELECT create_flashcard_deck_v1($1,$2,$3) AS result',[uuidv7(),title,input.clientKey])).rows[0]?.result;
      if(result?.status==='rejected'){
        if(result.reason!=='title_conflict')throw new Error('invalid_flashcard_deck_result');
        return result;
      }
      if(!result||!['created','replayed'].includes(result.status)||!result.deck||!uuid(result.deck.id)||result.deck.workspaceId!==input.workspaceId
        ||result.deck.title!==title||typeof result.deck.createdAt!=='string'||!Number.isFinite(Date.parse(result.deck.createdAt)))throw new Error('invalid_flashcard_deck_result');
      return {...result,deck:{...result.deck,createdAt:new Date(result.deck.createdAt).toISOString()}};
    });
    // Throw only after COMMIT: a rollback would erase the terminal rejection.
    if(outcome.status==='rejected')throw new CommittedDeckTitleConflict();
    return outcome;
  }};
}
function uuid(value:unknown){return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
