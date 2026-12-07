import type {ModelProvider} from '../ai/model-provider';

export const VARIANT_MEANING_JSON_SCHEMA={type:'object',additionalProperties:false,required:['sameConcept','meaningfullyChanged'],properties:{sameConcept:{type:'boolean'},meaningfullyChanged:{type:'boolean'}}} as const;

export function validateVariantMeaningOutput(value:unknown):value is {sameConcept:boolean;meaningfullyChanged:boolean}{
  return record(value)&&Object.keys(value).every(key=>key==='sameConcept'||key==='meaningfullyChanged')
    &&typeof value.sameConcept==='boolean'&&typeof value.meaningfullyChanged==='boolean';
}

/** A semantic signal, not a substitute for independent solving or source verification. */
export async function checkVariantMeaning(input:{model:ModelProvider;parent:unknown;candidate:unknown;externalAiAllowed:boolean}) {
  if(input.externalAiAllowed!==true) throw new Error('external_ai_consent_required');
  const parent=question(input.parent),candidate=question(input.candidate);
  if(!record(input.parent)||!Array.isArray(input.parent.sources)) throw new Error('invalid_variant_meaning_input');
  const sources=input.parent.sources.map(source=>{
    if(!record(source)||typeof source.sourceQuote!=='string'||!source.sourceQuote.trim()) throw new Error('invalid_variant_meaning_input');
    return source.sourceQuote;
  });
  if(!sources.length||sources.reduce((sum,text)=>sum+text.length,0)>20_000) throw new Error('invalid_variant_meaning_input');
  const result=await input.model.generateObject<unknown>({schemaVersion:1,taskType:'question.validate',responseSchema:VARIANT_MEANING_JSON_SCHEMA,
    input:{purpose:'variant_semantics',parent,candidate,sources:[...new Set(sources)]}});
  const value=result.object;
  if(!validateVariantMeaningOutput(value)) throw new Error('invalid_variant_meaning');
  return {sameConcept:value.sameConcept,meaningfullyChanged:value.meaningfullyChanged};
}
function question(value:unknown) {
  if(!record(value)||typeof value.type!=='string'||typeof value.stem!=='string'||!value.stem.trim()||value.stem.length>20_000
    ||!Array.isArray(value.options)||value.options.length>8) throw new Error('invalid_variant_meaning_input');
  return {type:value.type,stem:value.stem,options:value.options.map(option=>{
    if(!record(option)||typeof option.id!=='string'||typeof option.text!=='string'||option.text.length>2000) throw new Error('invalid_variant_meaning_input');
    return {id:option.id,text:option.text};
  })};
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
