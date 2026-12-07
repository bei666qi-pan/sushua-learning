import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardListReader} from './card-list-module';
import {isUuid} from './validation';

/** GET /api/v1/flashcard-decks/[id]/export：导出卡组为 CSV（正面,背面）。 */
export function createFlashcardDeckExportHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};cards?:ReturnType<typeof createFlashcardListReader>}){
  return async(request:Request,deckId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    if(!isUuid(deckId))return fail(404,'not_found');
    if(request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    const workspaceId=new URL(request.url).searchParams.get('workspace_id');
    if(!isUuid(workspaceId))return fail(400,'invalid_card_query');
    if(!input.identity||!input.cards)return fail(503,'cards_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      const items=await input.cards.all({learnerId:current.learnerId},{workspaceId,deckId});
      const csv='﻿front,back\n'+items.map(item=>`${cell(item.front)},${cell(item.back)}`).join('\n')+'\n';
      if(current?.kind==='guest')return fail(503,'cards_unavailable');
      return new Response(csv,{status:200,headers:{'content-type':'text/csv; charset=utf-8','cache-control':'private, no-store',vary:'Cookie',
        'content-disposition':`attachment; filename="deck-${deckId}.csv"`}});
    }catch(cause){
      const code=cause instanceof Error?cause.message:'';
      if(code==='flashcard_deck_not_found')return fail(404,'not_found');
      if(code==='flashcard_export_too_large')return fail(400,'export_too_large');
      return fail(503,'cards_unavailable');
    }
  };
}
/** CSV 单元格：防公式注入 + RFC4180 引号转义。 */
function cell(value:string){
  const safe=/^[=+\-@]/.test(value)?`'${value}`:value;
  return `"${safe.replace(/"/g,'""')}"`;
}
function fail(status:number,code:string){
  const messages:Record<string,string>={not_found:'卡组不存在或当前身份没有访问权限。',invalid_card_query:'导出参数无效。',
    export_too_large:'卡组超过5000张，暂不支持导出，请联系支持。',cards_unavailable:'暂时无法导出卡组，请重试。',origin_not_allowed:'请求来源不被允许。'};
  return Response.json({error:{code,message:messages[code]??'暂时无法导出卡组，请重试。',retryable:status===503},request_id:uuidv7()},
    {status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});
}
