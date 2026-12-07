import type {PostgresRuntime} from '@/db/postgres/runtime';

export type CardConfirmation={workspaceId:string;cardId:string;versionId:string;reviewed?:boolean;useGenerated?:boolean};
export function createCardConfirmationModule(runtime:PostgresRuntime){
  return {async confirm(actor:{learnerId:string},input:CardConfirmation){
    if(input?.reviewed!==true&&input?.useGenerated!==true)throw new Error('explicit_review_required');
    if(![actor?.learnerId,input.workspaceId,input.cardId,input.versionId].every(uuid))throw new Error('invalid_card_confirmation');
    return runtime.withTenant({learnerId:actor.learnerId,workspaceId:input.workspaceId},async({query})=>{
      const result=await query<{version_id:string}>('SELECT confirm_generated_card_v1($1,$2) AS version_id',[input.cardId,input.versionId]);
      if(result.rows[0]?.version_id!==input.versionId)throw new Error('invalid_card_confirmation_result');
      return {cardId:input.cardId,versionId:input.versionId,status:'ready' as const};
    });
  }};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
