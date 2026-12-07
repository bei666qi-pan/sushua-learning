import {buildDataArchive,type DataKind,type DataSnapshot} from './model';
export type OperationRow={id:string;learner_id:string;kind:DataKind;scope:'all'|'selected';course_ids:string[];purge_ids:string[];cleanup_prefixes?:string[];created_at:string|Date;input?:{includeSources?:boolean;exportLocale?:string};lease_token:string};
type Ports={snapshot():Promise<DataSnapshot>;writeArchive(bytes:Uint8Array):Promise<void>;removeCourse(id:string):Promise<void>;removePrivatePrefix?(prefix:string):Promise<void>;removeTransferredRecordings?():Promise<void>;finishDelete():Promise<void|boolean>;complete():Promise<void>;fail():Promise<void>};
export async function processDataOperation(op:OperationRow,ports:Ports){
 try{
  if(op.kind==='delete'){
   for(const id of op.purge_ids)await ports.removeCourse(id);
   for(const prefix of op.cleanup_prefixes??[]){if(!ports.removePrivatePrefix)throw Error('cleanup_unavailable');await ports.removePrivatePrefix(prefix);}
   if(ports.removeTransferredRecordings)await ports.removeTransferredRecordings();
   if(await ports.finishDelete()===false)return;
  }else{
   const snapshot=await ports.snapshot();
   await ports.writeArchive(await buildDataArchive(op.kind,snapshot,new Date(op.created_at).toISOString(),{locale:op.input?.exportLocale,includeSources:op.input?.includeSources===true}));
  }
  await ports.complete();
 }catch{await ports.fail();}
}
