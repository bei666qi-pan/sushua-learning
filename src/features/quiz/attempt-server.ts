import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createAttemptCompletionModule } from "./attempt-completion-module";
import { createAttemptWriteModule } from "./attempt-write-module";
import { createAttemptReadModule } from './attempt-read-module';
import { createResponseWriteModule } from "./response-write-module";
import {isFeatureEnabled} from '@/lib/feature-flags';

const servers = globalThis as typeof globalThis & {
  __sushuaAttemptWriter?: ReturnType<typeof createAttemptWriteModule>;
  __sushuaResponseWriter?: ReturnType<typeof createResponseWriteModule>;
  __sushuaAttemptCompletion?: ReturnType<typeof createAttemptCompletionModule>;
  __sushuaAttemptReader?: ReturnType<typeof createAttemptReadModule>;
};

export function getAttemptWriteServer() {
  return servers.__sushuaAttemptWriter ??= createAttemptWriteModule(getPostgresServerRuntime());
}

export function getAttemptReadServer() {
  return servers.__sushuaAttemptReader ??= createAttemptReadModule(getPostgresServerRuntime());
}

export function getResponseWriteServer() {
  return servers.__sushuaResponseWriter ??= createResponseWriteModule(getPostgresServerRuntime(),{
    onWrongResponse:async(tx,actor,response)=>{
      if(!isFeatureEnabled('course_retests'))return;
      const {registerWrongResponseTx}=await import('@/features/courses/retests-store');
      await registerWrongResponseTx(tx,actor,{responseId:response.id});
    },
  });
}

export function getAttemptCompletionServer() {
  return servers.__sushuaAttemptCompletion ??= createAttemptCompletionModule(getPostgresServerRuntime());
}
