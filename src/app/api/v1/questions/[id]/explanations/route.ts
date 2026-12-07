import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from "@/features/auth/current-identity-server";
import { getJobDispatcherServer } from "@/features/jobs/dispatcher-server";
import { createExplanationGenerationHandler } from "@/features/explanations/explanation-generation-api";
import { getExplanationGenerationRequestServer } from "@/features/explanations/explanation-generation-server";
import { getQuestionReadServer } from "@/features/questions/question-read-server";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
 async function postInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled("grounded_explanations");
  return createExplanationGenerationHandler({ enabled, ...(enabled ? { identity: getCurrentIdentityServer(), questions: getQuestionReadServer(), requests: getExplanationGenerationRequestServer(), dispatcher: getJobDispatcherServer() } : {}) })(request, (await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
