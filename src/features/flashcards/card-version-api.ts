import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardVersionReader} from './card-version-reader';

export function createFlashcardVersionHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};reader?:ReturnType<typeof createFlashcardVersionReader>}){
 return async(request:Request,versionId:string):Promise<Response>=>{
  if(!input.enabled)return fail(404,'not_found');
  const params=new URL(request.url).searchParams,workspaceId=params.get('workspace_id'),expected=request.headers.get('x-sushua-learner-id');
  if(!uuid(versionId)||!uuid(workspaceId)||params.size!==1||(expected!==null&&!uuid(expected)))return fail(400,'invalid_card_version_query');
  if(!input.identity||!input.reader)return fail(503,'card_unavailable');
  let current:CurrentIdentity|undefined;
  try{
   current=await input.identity.resolve(request);
   if(expected&&expected!==current.learnerId)return cookie(fail(409,'learner_identity_changed'));
   const data=await input.reader.read({learnerId:current.learnerId},{workspaceId,versionId});
   return cookie(data?json({data,meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:current.learnerId}},200):fail(404,'not_found'));
  }catch{return cookie(fail(503,'card_unavailable'));}
  function cookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){return json({error:{code,message:status===409?'学习身份已变化，请重新打开卡片。':status===404?'卡片不存在或没有访问权限。':'暂时无法读取卡片，请检查后重试。',retryable:status===503},request_id:uuidv7()},status);}
