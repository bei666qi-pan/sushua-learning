import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getWorkspaceServer} from '@/features/workspace/server';
import {getQuestionReadServer} from '@/features/questions/question-read-server';
import {createWorkspacePublicationHandlers} from '@/features/public-banks/workspace-publication';
import {getDb} from '@/lib/db';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime='nodejs';export const dynamic='force-dynamic';
type Context={params:Promise<{id:string}>};
async function handle(request:Request,context:Context,method:'GET'|'POST'|'DELETE'){
 if(!isFeatureEnabled('workspace_library'))return Response.json({error:{message:'服务暂未开放'}},{status:404});
 const handlers=createWorkspacePublicationHandlers({enabled:true,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,identity:getCurrentIdentityServer(),source:{getOwnedWorkspace:getWorkspaceServer().getOwnedWorkspace,listWorkspaceQuestions:getQuestionReadServer().listWorkspaceQuestions},database:getDb});
 return handlers[method](request,(await context.params).id);
}
export const GET=withRequestLanguage((r:Request,c:Context)=>handle(r,c,'GET'));
export const POST=withRequestLanguage((r:Request,c:Context)=>handle(r,c,'POST'));
export const DELETE=withRequestLanguage((r:Request,c:Context)=>handle(r,c,'DELETE'));
