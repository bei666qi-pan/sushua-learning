import type { PostgresRuntime } from "@/db/postgres/runtime";

type ClaimContext = {
  learnerId: string;
  userId: string;
};

type ClaimResult =
  | { status: "claimed" | "already_claimed"; learnerId: string }
  | { status: "conflict"; learnerId: string; existingLearnerId: string };

type PendingGuestPreview = {
  guestId: string; heldAt: string; courseCount: number; courses: Array<{id: string; title: string}>;
  annotationCount: number; attemptCount: number; sharedMembershipCount: number; bonusEnergy: number; energyMerged: boolean;
};

export function createGuestClaimService(runtime: PostgresRuntime) {
  return {
    async pending(context: ClaimContext): Promise<PendingGuestPreview[]> {
      return runtime.withTenant(context, async ({ query }) => {
        const result = await query<{ previews: PendingGuestPreview[] }>(
          'SELECT pending_guest_previews_v1() AS previews',
        );
        if (!result.rows[0]) throw new Error('guest_pending_no_result');
        return result.rows[0].previews;
      });
    },
    async hold(context: ClaimContext, input: { tokenHash: string }): Promise<'held' | 'already_held'> {
      return runtime.withTenant(context, async ({ query }) => {
        const result = await query<{ status: 'held' | 'already_held' }>(
          'SELECT hold_guest_for_account_v1($1,$2) AS status', [context.learnerId, input.tokenHash],
        );
        if (!result.rows[0]) throw new Error('guest_hold_no_result');
        return result.rows[0].status;
      });
    },
    async claim(context: ClaimContext, input: { tokenHash: string }): Promise<ClaimResult> {
      return runtime.withTenant(context, async ({ query }) => {
        const result = await query<{
          status: ClaimResult["status"];
          learner_id: string;
          existing_learner_id: string | null;
        }>("SELECT * FROM claim_guest_learner($1)", [input.tokenHash]);
        const row = result.rows[0];
        if (!row) throw new Error("guest_claim_no_result");
        if (row.status === "conflict") {
          if (!row.existing_learner_id) throw new Error("guest_claim_conflict_missing_learner");
          return {
            status: "conflict",
            learnerId: row.learner_id,
            existingLearnerId: row.existing_learner_id,
          };
        }
        return { status: row.status, learnerId: row.learner_id };
      });
    },
  };
}
