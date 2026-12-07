import {withRequestLanguage} from '@/i18n/generation';
import { getAuthServer } from "@/features/auth/server";
import { getGuestClaimServer, getGuestSessionServer } from "@/features/auth/guest-server";
import { createWorkspaceClaimHandler } from "@/features/workspace/claim-api";
import { getWorkspaceServer } from "@/features/workspace/server";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getLegacyClaimServer, getLearnerResolutionServer } from "@/features/legacy/server";
import {claimAnnotations,annotationClaimError} from '@/features/annotations/claim-server';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

 async function postInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled("guest_claim");
  const {id}=await context.params;
  if(enabled&&isFeatureEnabled('question_annotations')){
    const text=await request.clone().text();
    // Legacy owner-key claims retain their existing capability-based path.
    if(!text.trim()){
      if(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin)return Response.json({error:{code:'invalid_origin'}},{status:403});
      try{return Response.json({data:await claimAnnotations(request,{workspaceId:id})});}catch(e){return annotationClaimError(e);}
    }
  }
  const handler = createWorkspaceClaimHandler({
    enabled,
    readUser: enabled ? async (incoming) => {
      const session = await getAuthServer().api.getSession({ headers: incoming.headers });
      return session?.user ? { id: session.user.id } : null;
    } : undefined,
    guests: enabled ? getGuestSessionServer() : undefined,
    claims: enabled ? getGuestClaimServer() : undefined,
    workspaces: enabled ? getWorkspaceServer() : undefined,
    legacyClaims: enabled ? getLegacyClaimServer() : undefined,
    learners: enabled ? getLearnerResolutionServer() : undefined,
  });
  return handler(request, id);
}

export const POST = withRequestLanguage(postInLanguage);
