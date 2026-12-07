import { updateMasteryV1, updateMasteryV2, type MasteryEvidence, type MasteryState } from './mastery-algorithm';

/** Verify an ordered, contiguous stream for ONE learner/concept, using frozen inputs only. */
export function replayMasteryEvents(payloads: unknown[]): MasteryState {
  if (!payloads.length) throw new Error('mastery_replay_unavailable');
  let previous: MasteryState | undefined;
  for (const payload of payloads) {
    if (payload == null) throw new Error('mastery_replay_unavailable');
    if (!record(payload) || payload.schemaVersion !== 1) throw new Error('invalid_mastery_replay');
    const v2 = payload.algorithmRevision === 'mastery-v2-repeat-10m';
    if (!v2 && payload.algorithmRevision !== 'mastery-v1-hints-positive') throw new Error('unsupported_mastery_revision');
    const before = state(payload.before);
    const after = state(payload.after);
    const evidence = input(payload.evidence);
    if (v2) {
      const weight = record(payload.evidence) ? payload.evidence.conceptWeight : undefined;
      if (!finite(weight) || weight < 0 || weight > 1) throw new Error('invalid_mastery_replay');
      evidence.conceptWeight = weight;
    }
    if (previous && !equal(previous, before)) throw new Error('mastery_replay_discontinuity');
    if (before.lastEvidenceAt && evidence.at < before.lastEvidenceAt) throw new Error('mastery_replay_discontinuity');
    const computed = (v2 ? updateMasteryV2 : updateMasteryV1)(before, evidence);
    if (!equal(computed, after)) throw new Error('mastery_replay_mismatch');
    previous = computed;
  }
  return previous!;
}

function state(value: unknown): MasteryState {
  if (!record(value) || !finite(value.probability) || value.probability < 0 || value.probability > 1
    || !integer(value.evidenceCount)) throw new Error('invalid_mastery_replay');
  return { probability: value.probability, evidenceCount: value.evidenceCount,
    lastEvidenceAt: value.lastEvidenceAt === null ? undefined : date(value.lastEvidenceAt) };
}

function input(value: unknown): MasteryEvidence {
  if (!record(value) || typeof value.correct !== 'boolean' || !integer(value.hintsUsed)
    || !integer(value.difficulty) || value.difficulty < 1 || value.difficulty > 5
    || !integer(value.durationMs) || !finite(value.novelty) || value.novelty < 0 || value.novelty > 1) {
    throw new Error('invalid_mastery_replay');
  }
  return { correct: value.correct, hintsUsed: value.hintsUsed, difficulty: value.difficulty as MasteryEvidence['difficulty'],
    durationMs: value.durationMs, novelty: value.novelty, at: date(value.at) };
}

function equal(a: MasteryState, b: MasteryState) {
  return Math.abs(a.probability - b.probability) < 1e-12 && a.evidenceCount === b.evidenceCount
    && a.lastEvidenceAt?.getTime() === b.lastEvidenceAt?.getTime();
}
function date(value: unknown): Date {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('invalid_mastery_replay');
  return new Date(value);
}
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function integer(value: unknown): value is number { return finite(value) && Number.isSafeInteger(value) && value >= 0; }
