import {currentGenerationLocale} from '@/i18n/generation';
import {currentAudioSourceLanguage} from '@/features/audio/source-language-server';
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { postgresSchema } from "./schema";
import {locksCapacity} from '../../features/capacity/transaction-order';

export type TenantContext = {
  learnerId: string;
  userId?: string;
  workspaceId?: string;
  shareTokenHash?: string;
};

export type TenantTransaction = {
  db: NodePgDatabase<typeof postgresSchema>;
  query<Row extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<Row>>;
};

export type PostgresRuntime = {
  withTenant<T>(context: TenantContext, operation: (transaction: TenantTransaction) => Promise<T>, options?: {purpose?: 'identity' | 'observation'}): Promise<T>;
  close(): Promise<void>;
};

export function createPostgresRuntime(input: {
  connectionString: string;
  maxConnections?: number;
  tenantContextMode?: "separate" | "combined";
}): PostgresRuntime {
  const pool = new Pool({
    connectionString: input.connectionString,
    max: input.maxConnections ?? 10,
    connectionTimeoutMillis: 10000,
    lock_timeout: 10000,
    idle_in_transaction_session_timeout: 180000,
  });
  // Presence has its own bounded pool so slow observation cannot consume the
  // connections needed to read or save learning data. It never schedules work.
  let observationPool: Pool | undefined;

  return {
    async withTenant<T>(context: TenantContext, operation: (transaction: TenantTransaction) => Promise<T>, options?: {purpose?: 'identity' | 'observation'}) {
      const independent = options?.purpose === 'identity' || options?.purpose === 'observation';
      const selectedPool = options?.purpose === 'observation'
        ? observationPool ??= new Pool({connectionString: input.connectionString, max: 2,
          application_name: 'sushua-observation', connectionTimeoutMillis: 2000,
          statement_timeout: 2000, idle_in_transaction_session_timeout: 5000})
        : pool;
      const client = await selectedPool.connect();
      try {
        await client.query("BEGIN");
        // These are short interactive/worker transactions. Expanded RLS plans can
        // cross PostgreSQL's JIT cost threshold and spend seconds compiling them.
        // Keep the setting transaction-local; authorization and policies still run.
        await client.query("SET LOCAL jit = off");
        await setTenantContext(client, context, input.tenantContextMode);
        const db = drizzle(client, { schema: postgresSchema });
        let capacityLocked=false;
        const transaction: TenantTransaction = {
          db,
          query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
            // Identity/session and presence transactions only touch their own
            // resources; their row/per-identity locks must not join admission.
            if(!independent&&!capacityLocked&&locksCapacity(text)){
              await client.query('SELECT pg_advisory_xact_lock(815101)');capacityLocked=true;
            }
            return client.query<Row>(text, values);
          },
        };
        const result = await operation(transaction);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: async () => {await Promise.all([pool.end(),observationPool?.end()]);},
  };
}

async function setTenantContext(client: PoolClient, context: TenantContext, mode?: "separate" | "combined"): Promise<void> {
  if (mode === "separate") await client.query("SELECT set_config('app.output_locale', $1, true), set_config('app.audio_source_language', $2, true)",[currentGenerationLocale(),currentAudioSourceLanguage()??'']);
  if (mode !== "separate") {
    await client.query(`SELECT set_config('app.learner_id', $1, true),
      set_config('app.user_id', $2, true),
      set_config('app.workspace_id', $3, true),
      set_config('app.share_token_hash', $4, true), set_config('app.output_locale', $5, true), set_config('app.audio_source_language', $6, true)`,
      [context.learnerId, context.userId ?? "", context.workspaceId ?? "", context.shareTokenHash ?? "", currentGenerationLocale(),currentAudioSourceLanguage()??'']);
    return;
  }
  await client.query("SELECT set_config('app.learner_id', $1, true)", [context.learnerId]);
  await client.query("SELECT set_config('app.user_id', $1, true)", [context.userId ?? ""]);
  await client.query("SELECT set_config('app.workspace_id', $1, true)", [context.workspaceId ?? ""]);
  await client.query("SELECT set_config('app.share_token_hash', $1, true)", [context.shareTokenHash ?? ""]);
}
