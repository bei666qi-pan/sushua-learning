import type {createQuestionReadModule} from './question-read-module';
import type {StorageAdapter} from '../storage/storage';
export async function readOriginalFigures(actor:{learnerId:string;userId?:string},versionId:string,reader:Pick<ReturnType<typeof createQuestionReadModule>,'getQuestionVersion'|'getQuestionSources'>,storage:Pick<StorageAdapter,'stat'|'createReadUrl'>){
 const question=await reader.getQuestionVersion(actor,{questionVersionId:versionId});
 const rubric=question.rubric as {originalFigures?:unknown};
 if(!Array.isArray(rubric?.originalFigures)||!rubric.originalFigures.length)return [];
 if(rubric.originalFigures.length>20)throw Error('invalid_original_figures');
 const sources=await reader.getQuestionSources(actor,{questionVersionId:versionId});
 const versions=new Set(sources.map(s=>s.documentVersionId));
 const items=[];
 for(const value of rubric.originalFigures){
  if(!value||typeof value!=='object')throw Error('invalid_original_figures');
  const {key,pageNumber}=value as {key?:unknown;pageNumber?:unknown};
  if(typeof key!=='string'||!Number.isSafeInteger(pageNumber)||Number(pageNumber)<1)throw Error('invalid_original_figures');
  const parts=key.split('/');
  if(parts.length!==6||parts[0]!=='tenant'||parts[1]!==question.workspaceId||!versions.has(parts[3])||parts[4]!=='visual'||!/^([a-f0-9]{64})\.png$/.test(parts[5]))throw Error('invalid_original_figures');
  const metadata=await storage.stat({key});
  if(metadata.mimeType!=='image/png'||metadata.sha256!==parts[5].slice(0,64)||metadata.sizeBytes>7*1024*1024)throw Error('invalid_original_figures');
  items.push({url:await storage.createReadUrl({key},300),pageNumber});
 }
 return items;
}
