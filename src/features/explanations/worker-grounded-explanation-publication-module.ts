import {currentUsageWork} from '@/features/energy/server';
import {billGeneratedOutputs,usagePublication} from '@/features/energy/usage-server';
import {resultText} from '@/features/energy/usage-v2';
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import { validateGroundedExplanation } from "./grounded-explanation-validator";

export function createWorkerGroundedExplanationPublicationModule(runtime: PostgresRuntime, options: { newId?: () => string } = {}) {
  const newId = options.newId ?? uuidv7;
  return {
    async publish(input: { jobId: string; expectedAttempt: number; generationId: string; explanation: unknown }) {
      const valid = validateGroundedExplanation(input.explanation);
      if (!valid.ok) throw new Error(`invalid_grounded_explanation:${valid.issues[0]?.code ?? "invalid"}`);
      const explanationId = newId();
      const draftHash = hash(input.explanation);
      const usage=currentUsageWork();return usagePublication(usage,()=>runtime.withTenant(usage?.actor??{ learnerId: uuidv7() }, async tx => {const {query}=tx;if(usage)await query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
        const result = await query<{ result: unknown }>(
          "SELECT publish_worker_grounded_explanation_v1($1,$2,$3,$4,$5,$6::jsonb) AS result",
          [input.jobId, input.expectedAttempt, input.generationId, explanationId, draftHash, JSON.stringify(input.explanation)],
        );
        const row = result.rows[0]?.result;
        if (!record(row) || !uuid(row.explanationId) || !uuid(row.questionVersionId) || !mode(row.mode) || row.strictGrounding !== true) throw new Error("worker_grounded_explanation_publish_failed");
        if(usage)await billGeneratedOutputs(usage,tx,[{id:row.explanationId,text:resultText(input.explanation)}]);
        return { explanationId: row.explanationId, questionVersionId: row.questionVersionId, mode: row.mode, strictGrounding: true as const };
      }));
    },
  };
}

function hash(value: unknown) { return createHash("sha256").update(canonical(value)).digest("hex"); }
function canonical(value: unknown): string { if (value===null || typeof value==="boolean" || typeof value==="number" || typeof value==="string") return JSON.stringify(value); if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; if (!record(value)) throw new Error("invalid_grounded_explanation_hash"); return `{${Object.keys(value).sort().map((key)=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value==="object" && !Array.isArray(value); }
function uuid(value: unknown): value is string { return typeof value==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function mode(value: unknown): value is "hint" | "concise" | "step_by_step" | "distractors" | "simpler" | "example" | "mnemonic" { return typeof value==="string" && ["hint","concise","step_by_step","distractors","simpler","example","mnemonic"].includes(value); }
