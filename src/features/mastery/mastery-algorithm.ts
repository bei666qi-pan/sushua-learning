export type MasteryState = { probability: number; evidenceCount: number; lastEvidenceAt?: Date };
export type MasteryEvidence = { correct: boolean; hintsUsed: number; difficulty: 1|2|3|4|5; durationMs: number; novelty: number; conceptWeight?: number; at: Date };
const PRIOR = 0.35;

/** Pure, versionable v1 update: decay toward prior then apply weighted logit evidence. */
export function updateMasteryV1(state: MasteryState, evidence: MasteryEvidence): MasteryState {
  const elapsedDays = state.lastEvidenceAt ? Math.max(0, (evidence.at.getTime() - state.lastEvidenceAt.getTime()) / 86_400_000) : 0;
  const decayed = PRIOR + (bounded(state.probability) - PRIOR) * Math.pow(0.5, elapsedDays / 30);
  const hintWeight = evidence.correct && evidence.hintsUsed > 0 ? 0.5 : 1;
  const difficultyWeight = 0.8 + evidence.difficulty * 0.1;
  const speedWeight = evidence.durationMs > 120_000 ? 0.7 : 1;
  const noveltyWeight = Math.min(1, Math.max(0, evidence.novelty));
  const delta = (evidence.correct ? 1 : -1) * hintWeight * difficultyWeight * speedWeight * noveltyWeight;
  return { probability: logistic(logit(decayed) + delta), evidenceCount: state.evidenceCount + 1, lastEvidenceAt: evidence.at };
}

/** v2 separates concept attribution from the freshness of the response. */
export function updateMasteryV2(state: MasteryState, evidence: MasteryEvidence): MasteryState {
  const conceptWeight = Math.min(1, Math.max(0, evidence.conceptWeight ?? 1));
  return updateMasteryV1(state, { ...evidence, novelty: Math.min(1, Math.max(0, evidence.novelty)) * conceptWeight });
}
export const updateMastery = updateMasteryV2;
function bounded(value: number) { return Math.min(0.999, Math.max(0.001, value)); }
function logit(value: number) { const p = bounded(value); return Math.log(p / (1 - p)); }
function logistic(value: number) { return 1 / (1 + Math.exp(-value)); }
