import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createExplanationGenerationRequestModule } from "./explanation-generation-request-module";

const cache = globalThis as typeof globalThis & { __sushuaExplanationGenerationRequests?: ReturnType<typeof createExplanationGenerationRequestModule> };
export function getExplanationGenerationRequestServer() {
  if (!cache.__sushuaExplanationGenerationRequests) cache.__sushuaExplanationGenerationRequests = createExplanationGenerationRequestModule(getPostgresServerRuntime());
  return cache.__sushuaExplanationGenerationRequests;
}
