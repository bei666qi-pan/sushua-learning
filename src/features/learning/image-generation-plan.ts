import {createHash} from 'node:crypto';
import {isImageEvidence} from '../documents/image-evidence';
import type {MaterialBatchPlan,LearningSource} from './material-batches';

/** Images are their own evidence, never scored as a paragraph of OCR text. */
export function addImageFallback(plan:MaterialBatchPlan,sources:readonly LearningSource[],customCount?:number,used:ReadonlyArray<{chunkId:string;angle:string}>=[]):MaterialBatchPlan{
 const source=sources.find(isImageEvidence);if(!source)return plan;
 const chunkId=createHash('sha256').update(`image:${source.documentVersionId}:${source.sourceHash}`).digest('hex');
 const count=Math.min(3,customCount??3);
 const all=[...plan.batches,...plan.reserveBatches];
 const generationItems=['understand','compare','apply'].filter(angle=>!used.some(i=>i.chunkId===chunkId&&i.angle===angle)).slice(0,count).map((angle,ordinal)=>({id:createHash('sha256').update(`${plan.seed}:${chunkId}:${angle}`).digest('hex'),chunkId,angle,ordinal}));
 if(!generationItems.length)return plan;
 const evidence={objectKey:source.imageObjectKey!,sha256:source.imageObjectKey!.split('/').at(-1)!.slice(0,64),pageNumber:source.pageNumber};
 const seen=new Set<string>();let textBudget=4000;
 const reliableText=all.flatMap(b=>b.sources).filter(s=>{const key=s.blockId+':'+s.sourceQuote;if(seen.has(key)||s.sourceQuote.length>textBudget)return false;seen.add(key);textBudget-=s.sourceQuote.length;return true;}).map(s=>({...s,chunkId,generationItems}));
 const batch={ordinal:all.length,title:'看图练习',count:generationItems.length,sources:[{...source,chunkId,visualEvidence:evidence,generationItems},...reliableText]};
 return {...plan,targetQuestions:plan.targetQuestions||customCount||3,customCount:customCount!==undefined,maxAttempts:plan.maxAttempts+8,
  batches:plan.batches.length?plan.batches:[batch],reserveBatches:plan.batches.length?[...plan.reserveBatches,batch]:plan.reserveBatches};
}
export function isImageBatch(batch:{sources:LearningSource[]}){return batch.sources.some(source=>!!source.visualEvidence);}
