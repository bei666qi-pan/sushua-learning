import {bigint,boolean,integer,jsonb,numeric,pgTable,primaryKey,text,timestamp,uuid} from 'drizzle-orm/pg-core';

// SQL migration owns composite FKs, forced RLS, checks and worker-only writes.
// These are service-wide financial aggregates, never public Workspace content.
const amount=(name:string)=>numeric(name,{precision:14,scale:6});
const at=(name:string)=>timestamp(name,{withTimezone:true});
export const aiBudgetLimits=pgTable('ai_budget_limits',{
  scope:text('scope').primaryKey(),limitCost:amount('limit_cost').notNull(),currency:text('currency').notNull().default('CNY'),
});
export const aiModelBudgetPolicies=pgTable('ai_model_budget_policies',{
  provider:text('provider').notNull(),model:text('model').notNull(),taskType:text('task_type').notNull(),
  enabled:boolean('enabled').notNull().default(true),maxInputTokens:integer('max_input_tokens').notNull(),
  maxOutputTokens:integer('max_output_tokens').notNull(),unitRates:jsonb('unit_rates').notNull(),
},t=>[primaryKey({columns:[t.provider,t.model,t.taskType]})]);
export const aiBudgetAccounts=pgTable('ai_budget_accounts',{
  scope:text('scope').notNull(),scopeKey:text('scope_key').notNull(),bucketStart:at('bucket_start').notNull(),
  reservedCost:amount('reserved_cost').notNull().default('0'),actualCost:amount('actual_cost').notNull().default('0'),
  reservedTokens:bigint('reserved_tokens',{mode:'bigint'}).notNull().default(0n),
  actualTokens:bigint('actual_tokens',{mode:'bigint'}).notNull().default(0n),calls:integer('calls').notNull().default(0),
},t=>[primaryKey({columns:[t.scope,t.scopeKey,t.bucketStart]})]);
export const aiBudgetReservations=pgTable('ai_budget_reservations',{
  id:uuid('id').primaryKey(),workspaceId:uuid('workspace_id').notNull(),jobId:uuid('job_id').notNull(),
  jobAttempt:integer('job_attempt').notNull(),learnerId:uuid('learner_id').notNull(),
  provider:text('provider').notNull(),model:text('model').notNull(),taskType:text('task_type').notNull(),
  maxInputTokens:integer('max_input_tokens').notNull(),maxOutputTokens:integer('max_output_tokens').notNull(),
  unitRates:jsonb('unit_rates').notNull(),reservedCost:amount('reserved_cost').notNull(),actualCost:amount('actual_cost'),
  state:text('state').notNull().default('reserved'),receipt:jsonb('receipt'),overLimit:boolean('over_limit').notNull().default(false),
  providerRequestId:text('provider_request_id'),inputHash:text('input_hash'),auditGenerationId:uuid('audit_generation_id'),
  createdAt:at('created_at').notNull().defaultNow(),finishedAt:at('finished_at'),
});
export const aiBudgetReservationAccounts=pgTable('ai_budget_reservation_accounts',{
  workspaceId:uuid('workspace_id').notNull(),reservationId:uuid('reservation_id').notNull(),
  scope:text('scope').notNull(),scopeKey:text('scope_key').notNull(),bucketStart:at('bucket_start').notNull(),
},t=>[primaryKey({columns:[t.reservationId,t.scope]})]);
