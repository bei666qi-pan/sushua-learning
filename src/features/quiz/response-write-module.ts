import type { PostgresRuntime, TenantTransaction } from "@/db/postgres/runtime";
import { gradeMaterialResponse } from "./response-grading";

type Actor = { learnerId: string; workspaceId: string };
type Correctness = "correct" | "incorrect" | "partial" | "ungraded";

export type ResponseInput = {
  id: string;
  questionVersionId: string;
  sequence: number;
  response: string[];
  durationMs: number;
  hintsUsed?: number;
  selfEvaluation?: boolean;
  feedbackId?: string;
};

export type ResponseSnapshot = {
  id: string;
  questionVersionId: string;
  sequence: number;
  response: string[];
  normalizedResponse: string[];
  correctness: Correctness;
  score: number;
  maxScore: number;
};

export function createResponseWriteModule(runtime: PostgresRuntime, options: {
  onWrongResponse?: (tx: TenantTransaction, actor: Actor, response: ResponseSnapshot) => Promise<unknown>;
} = {}) {
  return {
    async submitBatch(actor: Actor, input: { attemptId: string; responses: ResponseInput[] }): Promise<{
      status: "created" | "replayed";
      responses: ResponseSnapshot[];
    }> {
      validate(actor, input);
      return runtime.withTenant(actor, async (tx) => {
        const {query}=tx;
        for(const item of input.responses)if(item.feedbackId){const feedback=await query('SELECT id FROM short_answer_feedback WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND attempt_id=$4 AND question_version_id=$5 AND answer=$6 AND result IS NOT NULL AND (response_id IS NULL OR response_id=$7) FOR UPDATE',[item.feedbackId,actor.workspaceId,actor.learnerId,input.attemptId,item.questionVersionId,item.response.join('\n').trim(),item.id]);if(!feedback.rows.length)throw Error('invalid_feedback_reference');}
        const questionVersions = await query<QuestionVersionRow>(
          `SELECT question_versions.id,questions.type,question_versions.answer,question_versions.options,question_versions.rubric
             FROM question_versions
             JOIN questions ON questions.id=question_versions.question_id
            WHERE question_versions.workspace_id=$1
              AND question_versions.id=ANY($2::uuid[])`,
          [actor.workspaceId, input.responses.map((item) => item.questionVersionId)],
        );
        const byId = new Map(questionVersions.rows.map((row) => [row.id, row]));
        const graded = input.responses.map((item) => grade(item, byId.get(item.questionVersionId)));
        const result = await query<{ result: unknown }>(
          "SELECT write_attempt_responses_v1($1,$2,$3::jsonb) AS result",
          [input.attemptId, actor.workspaceId, JSON.stringify(graded)],
        );
        const parsed=parseResult(result.rows[0]?.result);
        for(const item of input.responses)if(item.selfEvaluation!==undefined)await query(`INSERT INTO response_assessments(response_id,workspace_id,learner_id,method,self_evaluation) VALUES($1,$2,$3,'self',$4) ON CONFLICT DO NOTHING`,[item.id,actor.workspaceId,actor.learnerId,item.selfEvaluation]);
        for(const item of input.responses)if(item.feedbackId)await query('UPDATE short_answer_feedback SET response_id=$2 WHERE id=$1',[item.feedbackId,item.id]);
        // Persist the follow-up alongside the original answer. A failed queue
        // write rolls back both; a replay never creates another paid task.
        if(parsed.status==='created'&&options.onWrongResponse){
          for(const response of parsed.responses){
            if(response.correctness==='incorrect'||response.correctness==='partial')await options.onWrongResponse(tx,actor,response);
          }
        }
        return parsed;
      });
    },
  };
}

type QuestionVersionRow = { id: string; type: string; answer: unknown; options?:unknown; rubric?:Record<string,unknown> };

function grade(item: ResponseInput, row: QuestionVersionRow | undefined) {
  if (!row) throw new Error("question_version_not_found");
  if (!Array.isArray(row.answer) || !row.answer.every((value) => typeof value === "string")) {
    throw new Error("invalid_question_answer");
  }
  const graded = gradeMaterialResponse({type:row.type,answer:row.answer,response:item.response,options:row.options,gradingMode:typeof row.rubric?.gradingMode==='string'?row.rubric.gradingMode:undefined,selfEvaluation:item.selfEvaluation});
  return {
    id: item.id,
    questionVersionId: item.questionVersionId,
    sequence: item.sequence,
    response: item.response,
    normalizedResponse: graded.normalized,
    correctness: graded.correctness,
    score: graded.score,
    maxScore: 1,
    durationMs: item.durationMs,
    hintsUsed: item.hintsUsed ?? 0,
  };
}

function validate(actor: Actor, input: { attemptId: string; responses: ResponseInput[] }) {
  if (!uuidV7(actor.learnerId)) throw new Error("invalid_response_learner");
  if (!uuidV7(actor.workspaceId)) throw new Error("invalid_response_workspace");
  if (!uuidV7(input.attemptId)) throw new Error("invalid_response_attempt");
  if (!Array.isArray(input.responses) || input.responses.length < 1 || input.responses.length > 100) {
    throw new Error("invalid_response_batch");
  }
  const keys = new Set<string>();
  for (const item of input.responses) {
    if (!uuidV7(item.id) || !uuidV7(item.questionVersionId)
      || !Number.isSafeInteger(item.sequence) || item.sequence < 1
      || !Array.isArray(item.response) || !item.response.every((value) => typeof value === "string")
      || !Number.isSafeInteger(item.durationMs) || item.durationMs < 0
      || (item.feedbackId!==undefined&&!uuidV7(item.feedbackId))
      || (item.selfEvaluation !== undefined && typeof item.selfEvaluation !== 'boolean')
      || (item.hintsUsed !== undefined && (!Number.isSafeInteger(item.hintsUsed) || item.hintsUsed < 0 || item.hintsUsed > 2147483647))) {
      throw new Error("invalid_response_batch");
    }
    const key = `${item.questionVersionId}:${item.sequence}`;
    if (keys.has(key)) throw new Error("duplicate_response_sequence");
    keys.add(key);
  }
}

function parseResult(value: unknown): { status: "created" | "replayed"; responses: ResponseSnapshot[] } {
  if (!record(value) || (value.status !== "created" && value.status !== "replayed") || !Array.isArray(value.responses)) {
    throw new Error("invalid_response_write_result");
  }
  const responses = value.responses.map(parseSnapshot);
  return { status: value.status, responses };
}

function parseSnapshot(value: unknown): ResponseSnapshot {
  if (!record(value)) throw new Error("invalid_response_write_result");
  const { id, questionVersionId, sequence, response, normalizedResponse, correctness, score, maxScore } = value;
  if (!uuidV7(id)
    || !uuidV7(questionVersionId)
    || typeof sequence !== "number" || !Number.isSafeInteger(sequence)
    || !stringArray(response)
    || !stringArray(normalizedResponse)
    || (correctness !== "correct" && correctness !== "incorrect" && correctness !== "partial" && correctness !== "ungraded")
    || typeof score !== "number"
    || typeof maxScore !== "number") {
    throw new Error("invalid_response_write_result");
  }
  return {
    id,
    questionVersionId,
    sequence,
    response,
    normalizedResponse,
    correctness,
    score,
    maxScore,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
