import { getPostgresServerRuntime } from "@/db/postgres/server";
import { createWrongQuestionReadModule } from "./wrong-question-read-module";
import { createLearnerErrorModule } from './learner-error-module';

const servers = globalThis as typeof globalThis & {
  __sushuaWrongQuestionReader?: ReturnType<typeof createWrongQuestionReadModule>;
  __sushuaLearnerErrorWriter?: ReturnType<typeof createLearnerErrorModule>;
};

export function getWrongQuestionReadServer() {
  return servers.__sushuaWrongQuestionReader ??= createWrongQuestionReadModule(getPostgresServerRuntime());
}

export function getLearnerErrorServer() {
  return servers.__sushuaLearnerErrorWriter ??= createLearnerErrorModule(getPostgresServerRuntime());
}
