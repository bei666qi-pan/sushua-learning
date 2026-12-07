import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import { validateGroundedQuestionDraft } from "./grounded-question-draft-validator";
import { exactSourceQuote } from "./source-quote-match";

type Actor = { learnerId: string; workspaceId: string };
type Source = { source_representation?:"text"|"markdown"; document_version_id: string; page_id: string; block_id: string; bbox: [number, number, number, number]; source_quote: string; source_hash: string; relation: "supports_stem" | "supports_answer" | "supports_explanation" };
type Draft = { type: string; stem: string; options: unknown[]; answer: unknown[]; rubric: Record<string, unknown>; explanation?: string; difficulty: number; cognitive_level: string; chapter?: string; confidence: number; sources: Source[] };

export function createAiQuestionPublicationModule(runtime: PostgresRuntime, options: { newId?: () => string } = {}) {
  const newId = options.newId ?? uuidv7;
  return {
    async publish(actor: Actor, input: { generationId: string; provider: string; model: string; promptVersion: string; draft: unknown }) {
      validate(actor, input);
      const validation = validateGroundedQuestionDraft(input.draft);
      if (!validation.ok) throw new Error(`invalid_ai_question_draft:${validation.issues[0].code}`);
      const draft = input.draft as Draft;
      const questionId = newId();
      const questionVersionId = newId();
      return runtime.withTenant(actor, async ({ query }) => {
        const generation = await query<{ id: string }>("SELECT id FROM ai_generations WHERE workspace_id=$1 AND id=$2", [actor.workspaceId, input.generationId]);
        if (!generation.rows[0]) throw new Error("ai_generation_not_found");
        const exactQuotes: string[] = [];
        for (const source of draft.sources) {
          const block = await query<{ source_text: string | null }>(
            `SELECT sushua_source_representation(text,markdown,block_type::text,$6) AS source_text
               FROM blocks
              WHERE workspace_id=$1 AND document_version_id=$2 AND page_id=$3 AND id=$4 AND source_hash=$5 AND deleted_at IS NULL`,
            [actor.workspaceId, source.document_version_id, source.page_id, source.block_id, source.source_hash,source.source_representation??"text"],
          );
          const sourceText = block.rows[0]?.source_text;
          const exact = typeof sourceText === "string" ? exactSourceQuote(sourceText, source.source_quote) : null;
          if (!exact || exact.length > 5000) throw new Error("ai_question_source_not_grounded");
          exactQuotes.push(exact);
        }
        await query(
          "INSERT INTO questions(id,workspace_id,origin,type,status,created_by_learner_id) VALUES($1,$2,'ai',$3,'draft',$4)",
          [questionId, actor.workspaceId, draft.type, actor.learnerId],
        );
        await query(
          `INSERT INTO question_versions(
             id,workspace_id,question_id,version,stem,options,answer,rubric,explanation,difficulty,cognitive_level,chapter,confidence,generator_model,prompt_version,ai_generation_id,created_by_learner_id
           ) VALUES($1,$2,$3,1,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [questionVersionId, actor.workspaceId, questionId, draft.stem, JSON.stringify(draft.options), JSON.stringify(draft.answer), JSON.stringify(draft.rubric), draft.explanation ?? null, draft.difficulty, draft.cognitive_level, draft.chapter ?? null, draft.confidence, input.model, input.promptVersion, input.generationId, actor.learnerId],
        );
        for (const [index, source] of draft.sources.entries()) {
          await query(
            `INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation,source_representation)
             VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
            [questionVersionId, actor.workspaceId, source.document_version_id, source.page_id, source.block_id, JSON.stringify(source.bbox), exactQuotes[index], source.source_hash, source.relation,source.source_representation??"text"],
          );
        }
        const current = await query("UPDATE questions SET current_version_id=$1 WHERE workspace_id=$2 AND id=$3", [questionVersionId, actor.workspaceId, questionId]);
        if (current.rowCount !== 1) throw new Error("ai_question_publish_failed");
        return { questionId, questionVersionId, origin: "ai" as const, version: 1 };
      });
    },
  };
}

function validate(actor: Actor, input: { generationId: string; provider: string; model: string; promptVersion: string }) {
  if (!uuidV7(actor.learnerId) || !uuidV7(actor.workspaceId) || !uuidV7(input.generationId)) throw new Error("invalid_ai_question_identity");
  for (const value of [input.provider, input.model, input.promptVersion]) if (!value.trim() || value.length > 240) throw new Error("invalid_ai_question_metadata");
}
function uuidV7(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
