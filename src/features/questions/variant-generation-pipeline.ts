import type {ModelProvider} from '../ai/model-provider';
import type {createVariantPreparation} from './variant-preparation';
import {GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,validateGroundedQuestionDraft} from './grounded-question-draft-validator';
import {sourcesAreRetrieved} from './question-generation-pipeline';

type Parent=Awaited<ReturnType<ReturnType<typeof createVariantPreparation>['prepare']>>;
/** Input must be produced by the authorized preparation module, never request JSON. */
export function createVariantGenerationPipeline(input:{model:ModelProvider;
  checkAnswer(draft:unknown):Promise<{status:string}>;
  checkMeaning(parent:Parent,draft:unknown):Promise<{sameConcept:boolean;meaningfullyChanged:boolean}>;
}) {
  return {async generate(parent:Parent,externalAiAllowed:boolean) {
    if(externalAiAllowed!==true) throw new Error('external_ai_consent_required');
    if(typeof input.checkAnswer!=='function'||typeof input.checkMeaning!=='function') throw new Error('variant_validators_required');
    const result=await input.model.generateObject<unknown>({schemaVersion:1,taskType:'question.variant',responseSchema:GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,
      input:{parent:{type:parent.type,stem:parent.stem,options:parent.options},conceptIds:parent.conceptIds,
        targetDifficulty:parent.targetDifficulty,style:parent.style,sources:parent.sources}});
    const draft=result.object;
    const rejected={status:'failed_validation' as const};
    if(!validateGroundedQuestionDraft(draft).ok) return rejected;
    const fields=draft as Record<string,unknown>;
    if(fields.type!==parent.type || fields.difficulty!==parent.targetDifficulty
      || normalize(fields.stem as string)===normalize(parent.stem) || !sourcesAreRetrieved(draft,parent.sources)) return rejected;
    if((await input.checkAnswer(draft)).status!=='agreed') return rejected;
    const meaning=await input.checkMeaning(parent,draft);
    if(meaning.sameConcept!==true||meaning.meaningfullyChanged!==true) return rejected;
    return {status:'validated' as const,draft:structuredClone(draft),parentQuestionId:parent.parentQuestionId,
      parentVersionId:parent.parentVersionId,workspaceId:parent.workspaceId,conceptIds:[...parent.conceptIds],
      provider:result.provider,model:result.model,requestId:result.requestId};
  }};
}
function normalize(text:string){return text.normalize('NFKC').replace(/\s+/g,'').toLowerCase();}
