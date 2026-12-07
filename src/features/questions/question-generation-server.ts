import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createQuestionGenerationRequestModule } from "./question-generation-request-module";

const globalRequests = globalThis as typeof globalThis & { __sushuaQuestionGenerationRequests?: ReturnType<typeof createQuestionGenerationRequestModule> };

export function getQuestionGenerationRequestServer() {
  if (!globalRequests.__sushuaQuestionGenerationRequests) globalRequests.__sushuaQuestionGenerationRequests = createQuestionGenerationRequestModule(getPostgresServerRuntime());
  return globalRequests.__sushuaQuestionGenerationRequests;
}
