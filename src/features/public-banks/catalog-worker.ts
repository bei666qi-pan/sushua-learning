import type {DatabaseSync} from 'node:sqlite';
import {parseCatalog,type Catalog} from './catalog';
import {claimCatalog,checkpointCatalog,finishCatalog,deferCatalog,type CatalogInput} from './catalog-store';
export class CatalogPaused extends Error {constructor(){super('catalog_paused');}}
export type CatalogRequest={kind:'questions';input:CatalogInput}|{kind:'summary';title:string;parts:Catalog[]};
export type CatalogModel=(request:CatalogRequest)=>Promise<unknown>;

function batches(input:CatalogInput):CatalogInput[]{
 const result:CatalogInput[]=[];let group:CatalogInput['questions']=[],size=0;
 for(const q of input.questions){const length=JSON.stringify(q).length;
  if(group.length&&(group.length>=40||size+length>24000)){result.push({title:input.title,questions:group});group=[];size=0;}
  group.push(q);size+=length;
 }
 if(group.length)result.push({title:input.title,questions:group});return result;
}
function claimGrounded(source:string,claim:string):boolean {
 const haystack=source.toLowerCase();
 if(haystack.includes(claim.toLowerCase()))return true;
 const aliases:Record<string,string[]>={高考:['gaokao'],中考:['zhongkao'],国考:['guokao']};
 return (aliases[claim]??[]).some(alias=>haystack.includes(alias));
}
function grounded(result:Catalog,input:CatalogInput):Catalog {
 // Model naming must not add provenance or official-exam claims absent from the source.
 // Latin dataset titles (gaokao-biology) are the same claim as 高考.
 const source=JSON.stringify(input);
 for(const claim of result.displayTitle.match(/(?:19|20)\d{2}|真题|高考|中考|国考|官方|人教版|苏教版|北师大版/g)??[]){if(!claimGrounded(source,claim))throw Error('ungrounded_catalog_title');}
 return result;
}
function combine(result:Catalog,parts:Catalog[]):Catalog {
 const subjects=[...new Set(parts.flatMap(p=>p.subjects))],stages=[...new Set(parts.flatMap(p=>p.stages))];
 const grades=parts.map(p=>p.grade);const first=grades[0];
 const grade=first&&grades.every(g=>g?.stage===first.stage)?{stage:first.stage,from:Math.min(...grades.map(g=>g!.from)),to:Math.max(...grades.map(g=>g!.to))}:null;
 return {...result,subjects,stages,grade};
}
export async function processCatalogJob(db:DatabaseSync,model:CatalogModel,clock=Date.now,bankId?:number):Promise<boolean>{
 const job=claimCatalog(db,clock(),bankId);if(!job)return false;
 try {
  const inputs=batches(job.input);if(!inputs.length)throw Error('empty_catalog');
  const completed=[...job.parts];let cursor=0;
  const run=async(request:CatalogRequest):Promise<Catalog>=>{
   const index=cursor++;
   if(completed[index])return completed[index];
   if(!checkpointCatalog(db,job,completed,clock()))throw Error('catalog_cancelled');
   const result=grounded(parseCatalog(await model(request)),job.input);
   const merged=request.kind==='summary'?combine(result,request.parts):result;
   completed.push(merged);
   if(!checkpointCatalog(db,job,completed,clock()))throw Error('catalog_cancelled');
   return merged;
  };
  let parts:Catalog[]=[];
  for(const input of inputs)parts.push(await run({kind:'questions',input}));
  // Bound every summary call, even for a 2,000-question mixed bank. Intermediate summaries also resume.
  while(parts.length>1){const next:Catalog[]=[];
   for(let i=0;i<parts.length;i+=12){const group=parts.slice(i,i+12);next.push(group.length===1?group[0]:await run({kind:'summary',title:job.input.title,parts:group}));}
   parts=next;
  }
  finishCatalog(db,job,parts[0],clock());
 }catch(error){
  if(!(error instanceof CatalogPaused))console.error('public_bank_catalog_job_failed',job.bankId,error instanceof Error?error.message:'error');
  deferCatalog(db,job,error instanceof CatalogPaused?'paused':'failed',clock());
 }
 return true;
}
