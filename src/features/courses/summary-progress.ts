import type {NoteNode} from './model';

type Progress={version:1;fingerprint:string;parts:number;totalParts:number;generatedNodes:number;sourceChars:number;totalChars:number};
type Body=Record<string,unknown>;
/** Full input remains in the checkpoint; the readable note needs its cited evidence only. */
export function compactSummaryEvidence<T extends Body>(body:T):T{
 if(!Array.isArray(body.sources))return body;
 const ids=new Set<string>();
 function visit(node:NoteNode|undefined){
  if(!node)return;
  if(node.type==='sourceCitation'&&typeof node.attrs?.id==='string')ids.add(node.attrs.id);
  if(Array.isArray(node.attrs?.sourceIds))for(const id of node.attrs.sourceIds)if(typeof id==='string')ids.add(id);
  node.content?.forEach(visit);
 }
 visit(body.content as NoteNode|undefined);visit(body.originalContent as NoteNode|undefined);
 const seen=new Set<string>();
 return {...body,sources:body.sources.filter((source:{id:string})=>{
  if(!ids.has(source.id)||seen.has(source.id))return false;
  seen.add(source.id);return true;
 })};
}
function read(body:Body):Progress|undefined{
 const value=body.summaryProgress as Progress|undefined;
 if(!value)return;
 if(value.version!==1||typeof value.fingerprint!=='string'||!['parts','totalParts','generatedNodes','sourceChars','totalChars'].every(key=>Number.isSafeInteger(value[key as keyof Progress])&&Number(value[key as keyof Progress])>=0)||value.parts>value.totalParts||value.sourceChars>value.totalChars)throw Error('material_summary_checkpoint_invalid');
 return value;
}
/** Append only newly persisted ranges; edited paragraphs always remain authoritative. */
export function mergeSummaryProgress(current:Body|undefined,incoming:Body):Body{
 const next=read(incoming);
 if(!next||!current)return incoming;
 const previous=read(current);
 if(previous&&(previous.fingerprint!==next.fingerprint||previous.parts>next.parts||previous.generatedNodes>next.generatedNodes))throw Error('material_summary_checkpoint_invalid');
 if(previous?.parts===next.parts)return {...incoming,...current,summaryProgress:next,coverage:incoming.coverage};
 const content=current.content as NoteNode|undefined;
 const generated=incoming.content as NoteNode|undefined;
 if(!generated||generated.type!=='doc'||!Array.isArray(generated.content)||generated.content.length!==next.generatedNodes)throw Error('material_summary_checkpoint_invalid');
 // An old, already published note has no progress cursor: preserve its content.
 const mergedContent=previous?{type:'doc',content:[...(content?.content??[]),...generated.content.slice(previous.generatedNodes)]}:content;
 return {...incoming,...current,content:mergedContent??generated,sources:incoming.sources,coverage:incoming.coverage,summaryProgress:next};
}
