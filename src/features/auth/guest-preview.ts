import type { PostgresRuntime } from '@/db/postgres/runtime';

type GuestProof = { learnerId: string; tokenHash: string };
type GuestPreview = {
  guestId: string;
  expiresAt: Date;
  courseCount: number;
  courses: Array<{ id: string; title: string }>;
  annotationCount: number;
};

/** Read the proved guest's own data without changing either identity. */
export function createGuestPreviewService(runtime: PostgresRuntime) {
  return {
    async read(proof: GuestProof): Promise<GuestPreview | undefined> {
      return runtime.withTenant({ learnerId: proof.learnerId }, async ({ query }) => {
        const session = await query<{ expires_at: Date }>(
          `SELECT s.expires_at FROM guest_sessions s JOIN learners l ON l.id=s.learner_id
           WHERE s.learner_id=$1 AND s.token_hash=$2 AND s.expires_at>now()
             AND s.claimed_at IS NULL AND s.claimed_by_user_id IS NULL AND l.user_id IS NULL
           FOR SHARE OF s, l`, [proof.learnerId, proof.tokenHash],
        );
        if (!session.rows[0]) return undefined;
        const courses = await query<{ id: string; title: string; total: number }>(
          `SELECT id,title,count(*) OVER()::int AS total FROM workspaces
           WHERE created_by_learner_id=$1 AND deleted_at IS NULL AND NOT classroom_storage
           ORDER BY created_at DESC,id DESC LIMIT 100`, [proof.learnerId],
        );
        const annotations = await query<{ total: number }>(
          'SELECT count(*)::int AS total FROM annotation_documents WHERE learner_id=$1', [proof.learnerId],
        );
        return { guestId: proof.learnerId, expiresAt: session.rows[0].expires_at, courseCount: courses.rows[0]?.total ?? 0,
          courses: courses.rows.map(({ id, title }) => ({ id, title })), annotationCount: annotations.rows[0]?.total ?? 0 };
      });
    },
  };
}
