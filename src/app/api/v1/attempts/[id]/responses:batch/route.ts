import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from "@/features/auth/current-identity-server";
import { createAttemptHandlers } from "@/features/quiz/attempt-api";
import { getAttemptCompletionServer, getAttemptWriteServer, getResponseWriteServer } from "@/features/quiz/attempt-server";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handlers() {
  const enabled = isFeatureEnabled("server_attempts");
  return createAttemptHandlers({
    enabled,
    ...(enabled ? {
      identity: getCurrentIdentityServer(),
      attempts: getAttemptWriteServer(),
      responses: getResponseWriteServer(),
      completion: getAttemptCompletionServer(),
    } : {}),
  });
}

 async function postInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  return handlers().submitResponses(request, (await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
