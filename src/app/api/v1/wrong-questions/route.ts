import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from "@/features/auth/current-identity-server";
import { createWrongQuestionHandlers } from "@/features/wrong-questions/wrong-question-api";
import { getWrongQuestionReadServer } from "@/features/wrong-questions/wrong-question-server";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

 function getInLanguage(request: Request) {
  const enabled = isFeatureEnabled("wrong_questions_v2");
  return createWrongQuestionHandlers({
    enabled,
    ...(enabled ? { identity: getCurrentIdentityServer(), reader: getWrongQuestionReadServer() } : {}),
  }).LIST(request);
}

export const GET = withRequestLanguage(getInLanguage);
