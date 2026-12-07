export type AssessmentEvidence = {
  responseId: string;
  questionId: string;
  at: Date;
  correctness: 'correct' | 'incorrect' | 'partial';
};

const INDEPENDENT_INTERVAL_MS = 10 * 60 * 1000;

/** Read-time diagnosis; never mutates the raw evidence or FSRS schedule. */
export function assessMastery(
  state: { probability: number; lastEvidenceAt: Date | null },
  evidence: AssessmentEvidence[],
  now: Date,
) {
  if (!validDate(now) || !Number.isFinite(state.probability) || state.probability < 0 || state.probability > 1
    || (state.lastEvidenceAt !== null && !validDate(state.lastEvidenceAt))) throw new Error('invalid_mastery_assessment');
  if (state.lastEvidenceAt && state.lastEvidenceAt > now) throw new Error('mastery_time_conflict');
  const elapsedDays = state.lastEvidenceAt ? (now.getTime() - state.lastEvidenceAt.getTime()) / 86_400_000 : 0;
  const probability = .35 + (state.probability - .35) * Math.pow(.5, elapsedDays / 30);
  const seen = new Set<string>();
  const lastIndependent = new Map<string, number>();
  let independentEvidenceCount = 0;
  let latestTime = -Infinity;
  let latestCorrect = false;
  for (const item of [...evidence].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (!item.responseId || !item.questionId || !validDate(item.at)
      || !['correct', 'incorrect', 'partial'].includes(item.correctness)) throw new Error('invalid_mastery_assessment');
    if (item.at > now) throw new Error('mastery_time_conflict');
    if (seen.has(item.responseId)) continue;
    seen.add(item.responseId);
    const time = item.at.getTime();
    const previous = lastIndependent.get(item.questionId);
    if (previous === undefined || time - previous >= INDEPENDENT_INTERVAL_MS) {
      independentEvidenceCount += 1;
      lastIndependent.set(item.questionId, time);
    }
    // Equal timestamps do not establish order; any error at that instant blocks mastery.
    if (time > latestTime) { latestTime = time; latestCorrect = item.correctness === 'correct'; }
    else if (time === latestTime && item.correctness !== 'correct') latestCorrect = false;
  }
  const questionCount = lastIndependent.size;
  return {
    probability, independentEvidenceCount, questionCount,
    mastered: probability >= .8 && independentEvidenceCount >= 3 && questionCount >= 2 && latestCorrect,
    assessmentVersion: 'mastery-assessment-v1-10m' as const,
  };
}

function validDate(value: Date) { return value instanceof Date && Number.isFinite(value.getTime()); }
