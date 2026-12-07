import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from "@/features/auth/current-identity-server";
import { createQuestionReadHandlers } from "@/features/questions/question-read-api";
import { getQuestionReadServer } from "@/features/questions/question-read-server";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

 async function getInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled("grounded_generation");
  return createQuestionReadHandlers({ enabled, ...(enabled ? { identity: getCurrentIdentityServer(), reader: getQuestionReadServer() } : {}) }).LIST(request, (await context.params).id);
}

 async function postInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const {createQuestionGenerationHandler}=await import('@/features/questions/question-generation-api');
  const enabled = isFeatureEnabled("grounded_generation");
  if(!enabled)return createQuestionGenerationHandler({enabled})(request,(await context.params).id);
  const [{getQuestionGenerationRequestServer},{getJobDispatcherServer}]=await Promise.all([import('@/features/questions/question-generation-server'),import('@/features/jobs/dispatcher-server')]);
  return createQuestionGenerationHandler({enabled,identity:getCurrentIdentityServer(),requests:getQuestionGenerationRequestServer(),dispatcher:getJobDispatcherServer()})(request,(await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
