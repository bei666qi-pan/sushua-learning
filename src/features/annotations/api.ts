import {validScope,validOperation,type AnnotationScope} from './model';
import type {createAnnotationStore} from './store';
export type AnnotationIdentity={learnerId:string;kind:'guest'|'user';userId?:string;setCookie?:string};
export function createAnnotationHandler(deps:{enabled:boolean;origin?:string;resolve(request:Request):Promise<AnnotationIdentity>;authorize(request:Request,actor:AnnotationIdentity,scope:AnnotationScope):Promise<void>;store:ReturnType<typeof createAnnotationStore>}){
 return async(request:Request)=>{
  let cookie:string|undefined;
  const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store',...(cookie?{'set-cookie':cookie}:{})}});
  if(!deps.enabled)return reply({error:{code:'not_found'}},404);
  try{
   const url=new URL(request.url),writing=request.method==='POST';
   if(!['GET','POST'].includes(request.method))return reply({error:{code:'method_not_allowed'}},405);
   if(writing&&request.headers.get('origin')!==(deps.origin??url.origin))return reply({error:{code:'invalid_origin'}},403);
   const text=writing?await request.text():'';if(text.length>1_000_000)return reply({error:{code:'annotation_too_large'}},413);
   const body=writing?JSON.parse(text):{scope:JSON.parse(url.searchParams.get('scope')??'null')};
   if(!body||!validScope(body.scope)||writing&&(!Array.isArray(body.operations)||!body.operations.length||body.operations.length>100||!body.operations.every(validOperation)))return reply({error:{code:'invalid_annotation'}},400);
   const since=Number(url.searchParams.get('since')??0);if(!Number.isSafeInteger(since)||since<0)return reply({error:{code:'invalid_revision'}},400);
   const actor=await deps.resolve(request);cookie=actor.setCookie;
   const expected=request.headers.get('x-expected-learner-id');if(expected&&expected!==actor.learnerId)return reply({error:{code:'learner_changed'}},409);
   await deps.authorize(request,actor,body.scope);
   const value=writing?await deps.store.write(actor,body.scope,body.operations):await deps.store.read(actor,body.scope,since);
   return reply({data:!writing&&since&&!value.reset?{...value,document:undefined,revision:value.document.revision,initialized:value.document.initialized}:value,meta:{learnerId:actor.learnerId,identityKind:actor.kind}});
  }catch(e){
   const code=e instanceof SyntaxError?'invalid_annotation':e instanceof Error?e.message:'annotation_failed';
   const status=code==='annotation_not_found'?404:code.includes('conflict')||code==='learner_changed'?409:code==='invalid_annotation'?400:code==='annotation_full'?413:503;
   return reply({error:{code:status===503?'annotation_unavailable':code}},status);
  }
 };
}
