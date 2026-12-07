import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from "@/features/auth/current-identity-server";
import { createQuestionWriteHandler } from "@/features/questions/question-write-api";
import { getQuestionWriteServer } from "@/features/questions/question-write-server";
import { isFeatureEnabled } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

 async function patchInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled("grounded_generation");
  return createQuestionWriteHandler({
    enabled,
    ...(enabled ? { identity: getCurrentIdentityServer(), questions: getQuestionWriteServer() } : {}),
  })(request, (await context.params).id);
}

export const PATCH = withRequestLanguage(patchInLanguage);
