export type VariantStyle = 'same_style' | 'new_context';
export type PreparedVariantRequest = {
  workspaceId:string; parentQuestionId:string; parentVersionId:string;
  conceptIds:string[]; targetDifficulty:number; style:VariantStyle;
};
const uuid=(value:unknown):value is string=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/** Parent fields must come from an authorized immutable database snapshot, not the model. */
export function prepareVariantRequest(value:unknown):PreparedVariantRequest {
  if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('invalid_variant_request');
  const request=value as Record<string,unknown>;
  if(request.externalAiAllowed!==true) throw new Error('external_ai_consent_required');
  if(!uuid(request.workspaceId) || !uuid(request.parentQuestionId) || !uuid(request.parentVersionId)
    || typeof request.parentDifficulty!=='number' || !Number.isInteger(request.parentDifficulty) || request.parentDifficulty<1 || request.parentDifficulty>5
    || ![-1,0,1].includes(request.difficultyDelta as number)
    || !['same_style','new_context'].includes(request.style as string)) throw new Error('invalid_variant_request');
  if(!Array.isArray(request.conceptIds) || !request.conceptIds.length || !request.conceptIds.every(uuid)
    || new Set(request.conceptIds).size!==request.conceptIds.length) throw new Error('variant_parent_concepts_required');
  const targetDifficulty=request.parentDifficulty+(request.difficultyDelta as number);
  if(targetDifficulty<1 || targetDifficulty>5) throw new Error('variant_difficulty_unavailable');
  return {workspaceId:request.workspaceId,parentQuestionId:request.parentQuestionId,parentVersionId:request.parentVersionId,
    conceptIds:[...request.conceptIds],targetDifficulty,style:request.style as VariantStyle};
}
