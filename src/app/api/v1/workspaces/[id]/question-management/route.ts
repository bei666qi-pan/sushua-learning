import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createQuestionManagement} from '@/features/questions/question-management';
export const runtime='nodejs';export const dynamic='force-dynamic';
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
async function handle(request:Request,context:{params:Promise<{id:string}>}){
 const {id}=await context.params;const url=new URL(request.url);const post=request.method==='POST';
 if(post&&(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return Response.json({error:{message:'请求来源无效'}},{status:403});
 let body:Record<string,unknown>={};try{if(post)body=await request.json();}catch{return Response.json({error:{message:'请求格式无效'}},{status:400});}
 if(!body||typeof body!=='object'||Array.isArray(body))return Response.json({error:{message:'请求格式无效'}},{status:400});
 const document=post?body.documentVersionId:url.searchParams.get('document'),cursor=url.searchParams.get('cursor'),selected=url.searchParams.get('selected');
 if(!uuid(id)||!uuid(document)||(cursor&&!uuid(cursor))||(selected&&!uuid(selected))||(post&&(!uuid(body.questionId)||!uuid(body.baseVersionId)||typeof body.requestKey!=='string'||!body.requestKey.trim()||body.requestKey.length>180||!['edit','edit_answer','rate_answer','check','exclude'].includes(String(body.action)))))return Response.json({error:{message:'题目信息无效'}},{status:400});
 const identity=await getCurrentIdentityServer().resolve(request);const actor={workspaceId:id,learnerId:identity.learnerId};const service=createQuestionManagement(getPostgresServerRuntime());
 const reply=(data:unknown,status=200)=>{const r=Response.json(data,{status,headers:{'cache-control':'no-store'}});if(identity.kind==='guest')r.headers.set('set-cookie',identity.setCookie);return r;};
 try{return reply({data:post?await service.mutate(actor,String(document),body as never):await service.list(actor,String(document),cursor??undefined,selected??undefined)});}catch(e){const code=e instanceof Error?e.message:'';const invalid=['invalid_question_edit','invalid_question_answer','invalid_answer_rating'].includes(code);return reply({error:{message:code.includes('conflict')?'题目已被修改，请重新打开后再编辑。':code.includes('not_found')?'没有找到可管理的题目。':code==='invalid_question_answer'?'请检查答案是否完整。':code==='invalid_answer_rating'?'请重新选择答案准确性。':code==='invalid_question_edit'?'请检查题干、选项和答案是否完整。':'暂时无法保存，请稍后重试。'}},code.includes('conflict')?409:code.includes('not_found')?404:invalid?400:503);}
}
const localized=withRequestLanguage(handle);
export {localized as GET,localized as POST};
