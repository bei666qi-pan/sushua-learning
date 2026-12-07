import {courseRequest} from './client';
import {validNotebookCards,type Notebook} from './notebook-model';
import {uuid} from '../annotations/model';
/** Resume parent metadata before replaying ink, including after leaving a page. */
export async function syncNotebookDrafts(learnerId:string,workspaceId?:string,notebookId?:string) {
 const prefix=`sushua.notebook:${learnerId}:`;
 const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter((k):k is string=>!!k&&k.startsWith(prefix));
 for(const key of keys){
  const parts=key.slice(prefix.length).split(':');const courseId=parts[0];
  if(!uuid(courseId)||parts.length!==2||workspaceId&&workspaceId!==courseId||notebookId&&parts[1]!==notebookId)continue;
  let local:Notebook&{pending?:boolean};try{local=JSON.parse(localStorage.getItem(key)??'null');}catch{continue;}
  if(!local?.pending||!uuid(local.id)||!validNotebookCards(local.cards))continue;
  const saved=await courseRequest<Notebook>(courseId,'notebooks',local,undefined,learnerId);
  const fresh=JSON.parse(localStorage.getItem(key)??'null') as Notebook|null;
  if(!fresh||fresh.version>saved.version)continue;
  const changed=JSON.stringify(fresh.cards)!==JSON.stringify(local.cards);
  localStorage.setItem(key,JSON.stringify({...saved,cards:changed?fresh.cards:saved.cards,pending:changed}));
 }
}
