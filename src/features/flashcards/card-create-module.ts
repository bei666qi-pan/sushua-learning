import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
export type ManualFlashcardRequest={workspaceId:string;deckId:string;front:string;back:string;clientKey:string};
type Card={id:string;workspaceId:string;deckId:string;versionId:string;version:1;type:'basic';origin:'user';status:'ready';front:string;back:string;createdAt:string};
type Result={status:'created'|'replayed';card:Card};
const keys=['workspaceId','deckId','front','back','clientKey'];
export function createManualFlashcardModule(runtime:PostgresRuntime){
  return {async create(actor:{learnerId:string},input:ManualFlashcardRequest):Promise<Result>{
    if(!input||Object.keys(input).some(key=>!keys.includes(key))||!uuid(actor?.learnerId)||!uuid(input.workspaceId)||!uuid(input.deckId)
      ||!content(input.front)||!content(input.back)||typeof input.clientKey!=='string'||!input.clientKey.trim()||input.clientKey.trim()!==input.clientKey||input.clientKey.length>200)throw new Error('invalid_flashcard_request');
    const front=input.front.trim(),back=input.back.trim();
    return runtime.withTenant({workspaceId:input.workspaceId,learnerId:actor.learnerId},async({query})=>{
      const result=(await query<{result:Result}>('SELECT create_manual_flashcard_v1($1,$2,$3,$4,$5,$6) AS result',[uuidv7(),uuidv7(),input.deckId,front,back,input.clientKey])).rows[0]?.result;
      const card=result?.card;
      if(!result||!['created','replayed'].includes(result.status)||!card||!uuid(card.id)||!uuid(card.versionId)||card.workspaceId!==input.workspaceId
        ||card.deckId!==input.deckId||card.front!==front||card.back!==back||card.version!==1||card.type!=='basic'||card.origin!=='user'||card.status!=='ready'
        ||typeof card.createdAt!=='string'||!Number.isFinite(Date.parse(card.createdAt)))throw new Error('invalid_flashcard_result');
      return {...result,card:{...card,createdAt:new Date(card.createdAt).toISOString()}};
    });
  }};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function content(value:unknown):value is string{return typeof value==='string'&&value.trim().length>0&&[...value.trim()].length<=20000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);}
