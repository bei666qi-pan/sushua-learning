import {preparationRequest} from './client';
import {createSharedPreparationPoller} from './shared-preparation-poller';
import type {PreparationView} from './preparation';
const observers=new Map<string,{poller:ReturnType<typeof createSharedPreparationPoller<PreparationView>>;count:number;dispose:()=>void}>();
export function observePreparation(workspace:string,documentId:string|undefined,next:(value:PreparationView)=>void,error:(error:unknown)=>void){
 const key=JSON.stringify([workspace,documentId]);let entry=observers.get(key);
 if(!entry){const poller=createSharedPreparationPoller(signal=>preparationRequest(workspace,documentId,undefined,signal),{visible:()=>document.visibilityState!=='hidden'});
  const refresh=(event?:Event)=>{
   const detail=event?.type==='sushua:learning-updated'?(event as CustomEvent<{workspaceId?:string;documentVersionId?:string}>).detail:undefined;
   if(detail?.workspaceId&&detail.workspaceId!==workspace||documentId&&detail?.documentVersionId&&detail.documentVersionId!==documentId)return;
   poller.refresh();
  };window.addEventListener('sushua:learning-updated',refresh);document.addEventListener('visibilitychange',refresh);
  entry={poller,count:0,dispose:()=>{window.removeEventListener('sushua:learning-updated',refresh);document.removeEventListener('visibilitychange',refresh);}};observers.set(key,entry);
 }
 entry.count++;const unsubscribe=entry.poller.subscribe(next,error);
 return ()=>{unsubscribe();if(--entry.count===0){entry.dispose();observers.delete(key);}};
}
