import {prepareVariantRequest} from './variant-request';
import type {VariantParent} from './variant-parent-module';

export function createVariantPreparation(input:{parents:{load(actor:{learnerId:string},versionId:string):Promise<VariantParent>}}) {
  return {async prepare(actor:{learnerId:string},value:unknown) {
    if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('invalid_variant_request');
    const request=value as Record<string,unknown>;
    if(Object.keys(request).some(key=>!['parentVersionId','difficultyDelta','style','externalAiAllowed','maxSourceCharacters'].includes(key))) throw new Error('invalid_variant_request');
    if(request.externalAiAllowed!==undefined&&typeof request.externalAiAllowed!=='boolean') throw new Error('invalid_variant_request');
    if(typeof request.parentVersionId!=='string' || ![-1,0,1].includes(request.difficultyDelta as number)
      || !['same_style','new_context'].includes(request.style as string)
      || typeof request.maxSourceCharacters!=='number' || !Number.isSafeInteger(request.maxSourceCharacters)
      || request.maxSourceCharacters<1 || request.maxSourceCharacters>20_000) throw new Error('invalid_variant_request');
    const parent=await input.parents.load(actor,request.parentVersionId);
    const prepared=prepareVariantRequest({...parent,difficultyDelta:request.difficultyDelta,style:request.style,externalAiAllowed:true});
    if(parent.sources.reduce((sum,source)=>sum+source.sourceQuote.length,0)>request.maxSourceCharacters) throw new Error('variant_source_budget_exceeded');
    // Never truncate required evidence silently to meet a disclosure budget.
    return structuredClone({...prepared,type:parent.type,stem:parent.stem,options:parent.options,answer:parent.answer,sources:parent.sources});
  }};
}
