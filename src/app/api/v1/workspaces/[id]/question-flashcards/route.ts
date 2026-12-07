import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createQuestionFlashcards} from '@/features/learning/question-flashcards';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime='nodejs';export const dynamic='force-dynamic';
async function handle(request:Request,context:{params:Promise<{id:string}>}){
 if(!isFeatureEnabled('flashcards_v1'))return Response.json({error:'闪卡服务暂未开放'},{status:404});
 const workspaceId=(await context.params).id;
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workspaceId))return Response.json({error:'资料标识无效'},{status:400});
 if(request.method==='POST'&&(request.headers.get('origin')!==new URL(process.env.APP_URL??process.env.BETTER_AUTH_URL??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return Response.json({error:'请求来源无效'},{status:403});
 const current=await getCurrentIdentityServer().resolve(request);const actor={workspaceId,learnerId:current.learnerId};const cards=createQuestionFlashcards(getPostgresServerRuntime());
 const reply=(data:unknown,status=200)=>{const r=Response.json(data,{status,headers:{'cache-control':'no-store'}});if(current.kind==='guest')r.headers.set('set-cookie',current.setCookie);return r;};
 try{if(request.method==='GET')return reply({data:{items:await cards.list(actor)}});const body=await request.json();if(!Array.isArray(body.questionVersionIds))return reply({error:'请选择题目'},400);return reply({data:await cards.convert(actor,body.questionVersionIds)});}
 catch{return reply({error:'闪卡未全部完成，已生成内容会保留。请刷新题目列表后重试。'},503);}
}
const localized=withRequestLanguage(handle);
export {localized as GET,localized as POST};
