import type { PostgresRuntime } from '@/db/postgres/runtime';
import { assessMastery, type AssessmentEvidence } from './mastery-assessment';

export function createMasteryReadModule(runtime: PostgresRuntime, options: { now?: () => Date } = {}) {
  return {
    async get(actor: { learnerId: string; workspaceId: string }, input: { conceptId: string }) {
      for (const id of [actor.learnerId, actor.workspaceId, input.conceptId]) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('invalid_mastery_id');
      }
      return runtime.withTenant(actor, async ({ query }) => {
        // One statement ensures state and its evidence come from the same database snapshot.
        const result = await query<{
          probability: number; last_evidence_at: Date | null;
          evidence: Array<{ responseId: string; questionId: string; at: string; correctness: AssessmentEvidence['correctness'] }>;
        }>(`SELECT s.probability,s.last_evidence_at,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'responseId',r.id,'questionId',qv.question_id,'at',r.answered_at,'correctness',r.correctness))
            FROM mastery_events e
            JOIN responses r ON r.workspace_id=e.workspace_id AND r.id=e.response_id
            JOIN attempts a ON a.workspace_id=r.workspace_id AND a.id=r.attempt_id
            JOIN question_versions qv ON qv.workspace_id=r.workspace_id AND qv.id=r.question_version_id
            WHERE e.workspace_id=s.workspace_id AND e.learner_id=s.learner_id AND e.concept_id=s.concept_id
              AND a.learner_id=s.learner_id AND a.status='completed' AND r.correctness <> 'ungraded'
          ),'[]'::jsonb) AS evidence
          FROM mastery_states s WHERE s.workspace_id=$1 AND s.learner_id=$2 AND s.concept_id=$3`,
        [actor.workspaceId, actor.learnerId, input.conceptId]);
        const row = result.rows[0];
        if (!row) return null;
        return assessMastery({ probability: Number(row.probability), lastEvidenceAt: row.last_evidence_at },
          row.evidence.map((item) => ({ ...item, at: new Date(item.at) })), (options.now ?? (() => new Date()))());
      });
    },
  };
}
