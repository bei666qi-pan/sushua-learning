import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createQuestionWriteModule } from "./question-write-module";

const globalQuestionWriter = globalThis as typeof globalThis & { __sushuaQuestionWriter?: ReturnType<typeof createQuestionWriteModule> };

export function getQuestionWriteServer() {
  if (!globalQuestionWriter.__sushuaQuestionWriter) {
    globalQuestionWriter.__sushuaQuestionWriter = createQuestionWriteModule(getPostgresServerRuntime());
  }
  return globalQuestionWriter.__sushuaQuestionWriter;
}
