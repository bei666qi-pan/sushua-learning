import { sql } from "drizzle-orm";
import {aiBudgetLimits,aiModelBudgetPolicies,aiBudgetAccounts,aiBudgetReservations,aiBudgetReservationAccounts} from './model-budget-schema';
export {aiBudgetLimits,aiModelBudgetPolicies,aiBudgetAccounts,aiBudgetReservations,aiBudgetReservationAccounts};
import {flashcardDecks,flashcardDeckRequests,flashcards,flashcardVersions,flashcardSources,reviewStates,reviewLogs} from './flashcard-schema';
export {flashcardDecks,flashcardDeckRequests,flashcards,flashcardVersions,flashcardSources,reviewStates,reviewLogs};
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const workspaceVisibility = pgEnum("workspace_visibility", ["private", "link", "public"]);
export const workspaceRole = pgEnum("workspace_role", ["owner", "editor", "viewer"]);
export const sharePermission = pgEnum("share_permission", ["view", "copy"]);
export const workspaceMode = pgEnum("workspace_mode", [
  "question_bank",
  "study_material",
  "mixed",
  "unknown",
]);
export const jobType = pgEnum("job_type", ["file.scan", "document.parse", "document.cleanup", "question.generate", "explanation.generate"]);
export const aiGenerationStatus = pgEnum("ai_generation_status", ["queued", "running", "succeeded", "failed", "cancelled"]);
export const aiCacheScope = pgEnum("ai_cache_scope", ["private", "public"]);
export const budgetScope = pgEnum("budget_scope", ["site", "workspace", "learner", "task"]);
export const jobState = pgEnum("job_state", [
  "queued",
  "running",
  "succeeded",
  "partially_succeeded",
  "failed",
  "dead_lettered",
  "cancel_requested",
  "cancelled",
]);
export const documentParseStatus = pgEnum("document_parse_status", [
  "uploading",
  "scan_pending",
  "parsing",
  "ready",
  "failed",
]);
export const documentVersionStatus = pgEnum("document_version_status", [
  "uploading",
  "scan_pending",
  "scanned",
  "parsing",
  "ready",
  "failed",
]);
export const sourceAssetKind = pgEnum("source_asset_kind", [
  "original",
  "rendered_page",
  "block_image",
  "formula",
  "embedded",
]);
export const sourceAssetScanStatus = pgEnum("source_asset_scan_status", [
  "pending",
  "clean",
  "infected",
  "failed",
]);
export const sourceAssetUploadState = pgEnum("source_asset_upload_state", [
  "initiated",
  "uploaded",
  "aborted",
]);
export const documentBlockType = pgEnum("document_block_type", [
  "heading",
  "paragraph",
  "list",
  "list_item",
  "table",
  "table_cell",
  "formula",
  "image",
  "question_candidate",
  "answer_candidate",
  "text",
  "unknown",
]);
export const attemptMode = pgEnum("attempt_mode", ["practice", "exam", "review"]);
export const attemptStatus = pgEnum("attempt_status", ["active", "completed", "abandoned"]);
export const responseCorrectness = pgEnum("response_correctness", ["correct", "incorrect", "partial", "ungraded"]);

export const users = pgTable("users", {
  energyInviterId: uuid("energy_inviter_id"),
  energyGuestId: uuid("energy_guest_id"),
  energyGuestProof: text("energy_guest_proof"),
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("users_email_unique").on(table.email)]);

export const authSessions = pgTable("auth_sessions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("auth_sessions_token_hash_unique").on(table.token),
  index("auth_sessions_user_expires_idx").on(table.userId, table.expiresAt),
]);

export const authAccounts = pgTable("auth_accounts", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  issuer: text("issuer"),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token_ciphertext"),
  refreshToken: text("refresh_token_ciphertext"),
  idToken: text("id_token_ciphertext"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("auth_accounts_provider_unique").on(table.providerId, table.accountId),
  index("auth_accounts_user_idx").on(table.userId),
]);

export const authVerifications = pgTable("auth_verifications", {
  id: uuid("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("auth_verifications_identifier_expires_idx").on(table.identifier, table.expiresAt)]);

export const learners = pgTable("learners", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  mergedIntoId: uuid("merged_into_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("learners_user_id_unique").on(table.userId).where(sql`user_id IS NOT NULL`),
]);

export const guestSessions = pgTable("guest_sessions", {
  id: uuid("id").primaryKey(),
  learnerId: uuid("learner_id").notNull().references(() => learners.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimedByUserId: uuid("claimed_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("guest_sessions_token_hash_unique").on(table.tokenHash),
  uniqueIndex("guest_sessions_learner_unique").on(table.learnerId),
  index("guest_sessions_expires_at_idx").on(table.expiresAt),
]);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey(),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  visibility: workspaceVisibility("visibility").notNull().default("private"),
  createdByLearnerId: uuid("created_by_learner_id").notNull().references(() => learners.id),
  detectedMode: workspaceMode("detected_mode").notNull().default("unknown"),
  manualMode: workspaceMode("manual_mode"),
  idempotencyKey: text("idempotency_key"),
  createRequestHash: text("create_request_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("workspaces_slug_unique").on(table.slug),
  uniqueIndex("workspaces_creator_idempotency_unique")
    .on(table.createdByLearnerId, table.idempotencyKey)
    .where(sql`idempotency_key IS NOT NULL`),
  index("workspaces_visibility_created_idx").on(table.visibility, table.createdAt),
]);

export const workspaceMembers = pgTable("workspace_members", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  learnerId: uuid("learner_id").notNull().references(() => learners.id, { onDelete: "cascade" }),
  role: workspaceRole("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.learnerId] }),
  index("workspace_members_learner_idx").on(table.learnerId),
  uniqueIndex("workspace_members_single_owner").on(table.workspaceId).where(sql`role = 'owner'`),
]);

export const workspaceShares = pgTable("workspace_shares", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  permission: sharePermission("permission").notNull().default("view"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_shares_token_hash_unique").on(table.tokenHash),
  index("workspace_shares_workspace_idx").on(table.workspaceId),
]);

export const legacyBankMappings = pgTable("legacy_bank_mappings", {
  legacyBankId: text("legacy_bank_id").primaryKey(),
  legacySlug: text("legacy_slug").notNull(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  ownerKeyHash: text("owner_key_hash").notNull(),
  checksum: text("checksum").notNull(),
  migratedAt: timestamp("migrated_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimedByLearnerId: uuid("claimed_by_learner_id").references(() => learners.id, { onDelete: "set null" }),
}, (table) => [
  uniqueIndex("legacy_bank_mappings_slug_unique").on(table.legacySlug),
  uniqueIndex("legacy_bank_mappings_workspace_unique").on(table.workspaceId),
  index("legacy_bank_mappings_claimed_by_idx")
    .on(table.claimedByLearnerId)
    .where(sql`claimed_by_learner_id IS NOT NULL`),
]);

export const jobs = pgTable("jobs", {
  outputLocale: text("output_locale").notNull().default("zh-CN"),
  id: uuid("id").primaryKey(),
  schemaVersion: smallint("schema_version").notNull().default(1),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  learnerId: uuid("learner_id").references(() => learners.id, { onDelete: "set null" }),
  resourceId: uuid("resource_id").notNull(),
  type: jobType("type").notNull(),
  state: jobState("state").notNull().default("queued"),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  traceId: uuid("trace_id").notNull(),
  priority: smallint("priority").notNull().default(0),
  budget: jsonb("budget").notNull().default({}),
  progress: jsonb("progress").notNull(),
  checkpoint: jsonb("checkpoint"),
  attempt: integer("attempt").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull(),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull(),
  timeoutAt: timestamp("timeout_at", { withTimezone: true }),
  errorCode: text("error_code"),
  cancelReason: text("cancel_reason"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("jobs_workspace_type_idempotency_unique").on(table.workspaceId, table.type, table.idempotencyKey),
  index("jobs_workspace_created_idx").on(table.workspaceId, table.requestedAt, table.id),
  index("jobs_runnable_idx")
    .on(table.state, table.runAfter, table.priority, table.requestedAt, table.id)
    .where(sql`state IN ('queued', 'cancel_requested')`),
]);

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdByLearnerId: uuid("created_by_learner_id").references(() => learners.id).default(sql`app_current_learner_id()`),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  sha256: text("sha256").notNull(),
  language: text("language"),
  detectedMode: workspaceMode("detected_mode").notNull().default("unknown"),
  manualMode: workspaceMode("manual_mode"),
  parseStatus: documentParseStatus("parse_status").notNull().default("uploading"),
  currentVersionId: uuid("current_version_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("documents_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("documents_workspace_idempotency_unique").on(table.workspaceId, table.idempotencyKey),
  index("documents_workspace_created_idx").on(table.workspaceId, table.createdAt, table.id),
  index("documents_active_idx").on(table.workspaceId, table.createdAt, table.id).where(sql`deleted_at IS NULL`),
]);

export const documentVersions = pgTable("document_versions", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  sourceObjectKey: text("source_object_key").notNull(),
  contentHash: text("content_hash").notNull(),
  parseConfig: jsonb("parse_config").notNull().default({}),
  irSchemaVersion: text("ir_schema_version").notNull().default("sushua.document-ir.v1"),
  status: documentVersionStatus("status").notNull().default("uploading"),
  errorCode: text("error_code"),
  parseJobId: uuid("parse_job_id").references(() => jobs.id),
  irObjectKey: text("ir_object_key"),
  irSha256: text("ir_sha256"),
  parser: text("parser"),
  parserVersion: text("parser_version"),
  pageCount: integer("page_count"),
  parsedAt: timestamp("parsed_at", { withTimezone: true }),
  irIndexedSha256: text("ir_indexed_sha256"),
  irIndexedAt: timestamp("ir_indexed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("document_versions_document_version_unique").on(table.documentId, table.version),
  uniqueIndex("document_versions_document_hash_unique").on(table.documentId, table.contentHash),
  uniqueIndex("document_versions_workspace_document_id_unique").on(table.workspaceId, table.documentId, table.id),
  uniqueIndex("document_versions_workspace_id_unique").on(table.workspaceId, table.id),
  index("document_versions_document_created_idx").on(table.documentId, table.createdAt, table.id),
  index("document_versions_parse_job_idx").on(table.parseJobId).where(sql`parse_job_id IS NOT NULL`),
]);

export const sourceAssets = pgTable("source_assets", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentVersionId: uuid("document_version_id").notNull().references(() => documentVersions.id, { onDelete: "cascade" }),
  kind: sourceAssetKind("kind").notNull(),
  objectKey: text("object_key").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  sha256: text("sha256").notNull(),
  scanStatus: sourceAssetScanStatus("scan_status").notNull().default("pending"),
  storageUploadId: text("storage_upload_id"),
  uploadExpiresAt: timestamp("upload_expires_at", { withTimezone: true }),
  uploadState: sourceAssetUploadState("upload_state"),
  uploadCompletedAt: timestamp("upload_completed_at", { withTimezone: true }),
  completionIdempotencyKey: text("completion_idempotency_key"),
  completionRequestHash: text("completion_request_hash"),
  scanJobId: uuid("scan_job_id").references(() => jobs.id),
  scannedSha256: text("scanned_sha256"),
  scanSignature: text("scan_signature"),
  scanErrorCode: text("scan_error_code"),
  scannedAt: timestamp("scanned_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("source_assets_workspace_object_unique").on(table.workspaceId, table.objectKey),
  uniqueIndex("source_assets_workspace_upload_unique")
    .on(table.workspaceId, table.storageUploadId)
    .where(sql`storage_upload_id IS NOT NULL`),
  index("source_assets_version_idx").on(table.documentVersionId, table.id),
  index("source_assets_hash_idx").on(table.workspaceId, table.sha256),
  index("source_assets_scan_job_idx").on(table.scanJobId).where(sql`scan_job_id IS NOT NULL`),
]);

export const pages = pgTable("pages", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentVersionId: uuid("document_version_id").notNull(),
  pageNumber: integer("page_number").notNull(),
  width: doublePrecision("width").notNull(),
  height: doublePrecision("height").notNull(),
  renderedImageKey: text("rendered_image_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("pages_workspace_version_id_unique")
    .on(table.workspaceId, table.documentVersionId, table.id),
  uniqueIndex("pages_version_page_number_unique").on(table.documentVersionId, table.pageNumber),
  index("pages_workspace_version_page_idx").on(table.workspaceId, table.documentVersionId, table.pageNumber),
]);

export const blocks = pgTable("blocks", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentVersionId: uuid("document_version_id").notNull(),
  pageId: uuid("page_id").notNull(),
  parentBlockId: uuid("parent_block_id"),
  blockType: documentBlockType("block_type").notNull(),
  text: text("text"),
  markdown: text("markdown"),
  bbox: jsonb("bbox").notNull(),
  readingOrder: integer("reading_order").notNull(),
  confidence: doublePrecision("confidence").notNull(),
  headingLevel: smallint("heading_level"),
  tableStructure: jsonb("table_structure"),
  formulaLatex: text("formula_latex"),
  imageObjectKey: text("image_object_key"),
  sourceHash: text("source_hash").notNull(),
  sourceStartMs: integer("source_start_ms"),
  sourceEndMs: integer("source_end_ms"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("blocks_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("blocks_workspace_version_id_unique")
    .on(table.workspaceId, table.documentVersionId, table.id),
  uniqueIndex("blocks_page_reading_order_unique").on(table.pageId, table.readingOrder),
  index("blocks_workspace_version_page_idx").on(table.workspaceId, table.documentVersionId, table.pageId),
  index("blocks_source_hash_idx").on(table.sourceHash),
  index("blocks_active_idx")
    .on(table.workspaceId, table.documentVersionId, table.pageId, table.readingOrder)
    .where(sql`deleted_at IS NULL`),
]);

export const documentRevisions = pgTable("document_revisions", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentId: uuid("document_id").notNull(),
  baseDocumentVersionId: uuid("base_document_version_id").notNull(),
  revisionNumber: integer("revision_number").notNull(),
  createdByLearnerId: uuid("created_by_learner_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("document_revisions_workspace_revision_unique").on(table.workspaceId, table.documentId, table.revisionNumber),
  uniqueIndex("document_revisions_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("document_revisions_workspace_base_version_id_unique").on(table.workspaceId, table.id, table.baseDocumentVersionId),
  index("document_revisions_created_by_learner_idx").on(table.createdByLearnerId),
  index("document_revisions_document_base_version_idx").on(table.workspaceId, table.documentId, table.baseDocumentVersionId),
]);

export const documentRevisionBlocks = pgTable("document_revision_blocks", {
  revisionId: uuid("revision_id").notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  baseDocumentVersionId: uuid("base_document_version_id").notNull(),
  sourceBlockId: uuid("source_block_id").notNull(),
  operation: text("operation").notNull(),
  patch: jsonb("patch").notNull(),
}, (table) => [
  primaryKey({ columns: [table.revisionId, table.sourceBlockId] }),
  index("document_revision_blocks_revision_idx").on(table.workspaceId, table.revisionId, table.baseDocumentVersionId),
  index("document_revision_blocks_source_idx").on(table.workspaceId, table.baseDocumentVersionId, table.sourceBlockId),
]);

export const aiGenerations = pgTable("ai_generations", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  jobId: uuid("job_id").notNull(),
  taskType: jobType("task_type").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  inputHash: text("input_hash").notNull(),
  settings: jsonb("settings").notNull().default({}),
  status: aiGenerationStatus("status").notNull().default("queued"),
  schemaValid: boolean("schema_valid"),
  grounded: boolean("grounded"),
  inputTokens: integer("input_tokens"),
  cachedTokens: integer("cached_tokens"),
  outputTokens: integer("output_tokens"),
  cost: numeric("cost", { precision: 14, scale: 6 }),
  currency: text("currency").notNull().default("CNY"),
  latencyMs: integer("latency_ms"),
  providerRequestId: text("provider_request_id"),
  errorCode: text("error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("ai_generations_workspace_id_unique").on(table.workspaceId, table.id),
  index("ai_generations_workspace_created_idx").on(table.workspaceId, table.createdAt, table.id),
  index("ai_generations_job_idx").on(table.workspaceId, table.jobId),
]);

export const aiCache = pgTable("ai_cache", {
  cacheKey: text("cache_key").primaryKey(),
  scope: aiCacheScope("scope").notNull().default("private"),
  workspaceId: uuid("workspace_id"),
  documentVersionId: uuid("document_version_id"),
  sourceHash: text("source_hash"),
  questionVersionId: uuid("question_version_id"),
  taskType: jobType("task_type").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  settingsHash: text("settings_hash").notNull(),
  resultGenerationId: uuid("result_generation_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("ai_cache_private_lookup_idx").on(table.workspaceId, table.taskType, table.model, table.promptVersion, table.expiresAt),
]);

export const aiUsage = pgTable("ai_usage", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  learnerId: uuid("learner_id"),
  generationId: uuid("generation_id").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  taskType: jobType("task_type").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  cachedTokens: integer("cached_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  unitRates: jsonb("unit_rates").notNull().default({}),
  cost: numeric("cost", { precision: 14, scale: 6 }).notNull(),
  currency: text("currency").notNull().default("CNY"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
}, (table) => [index("ai_usage_workspace_occurred_idx").on(table.workspaceId, table.occurredAt, table.id)]);

export const budgetBuckets = pgTable("budget_buckets", {
  id: uuid("id").primaryKey(),
  scope: budgetScope("scope").notNull(),
  scopeId: text("scope_id").notNull(),
  workspaceId: uuid("workspace_id"),
  bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
  reservedCost: numeric("reserved_cost", { precision: 14, scale: 6 }).notNull().default("0"),
  actualCost: numeric("actual_cost", { precision: 14, scale: 6 }).notNull().default("0"),
  calls: integer("calls").notNull().default(0),
}, (table) => [
  uniqueIndex("budget_buckets_scope_unique").on(table.scope, table.scopeId, table.bucketStart),
  index("budget_buckets_workspace_bucket_idx").on(table.workspaceId, table.bucketStart),
]);

export const questionGenerationRequests = pgTable("question_generation_requests", {
  jobId: uuid("job_id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  documentVersionId: uuid("document_version_id").notNull(),
  maxSourceCharacters: integer("max_source_characters").notNull(),
  requestedCount: integer("requested_count").notNull(),
  requestHash: text("request_hash").notNull(),
  createdByLearnerId: uuid("created_by_learner_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("question_generation_requests_workspace_job_unique").on(table.workspaceId, table.jobId),
  index("question_generation_requests_document_idx").on(table.workspaceId, table.documentVersionId, table.createdAt, table.jobId),
]);

export const attempts = pgTable("attempts", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  learnerId: uuid("learner_id").notNull(),
  mode: attemptMode("mode").notNull(),
  status: attemptStatus("status").notNull().default("active"),
  clientKey: text("client_key").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("attempts_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("attempts_client_unique").on(table.learnerId, table.clientKey),
  index("attempts_learner_started_idx").on(table.learnerId, table.startedAt, table.id),
]);

export const responses = pgTable("responses", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  attemptId: uuid("attempt_id").notNull(),
  questionVersionId: uuid("question_version_id").notNull(),
  sequence: integer("sequence").notNull(),
  response: jsonb("response").notNull(),
  normalizedResponse: jsonb("normalized_response").notNull(),
  correctness: responseCorrectness("correctness").notNull(),
  score: numeric("score").notNull(),
  maxScore: numeric("max_score").notNull(),
  durationMs: integer("duration_ms").notNull().default(0),
  hintsUsed: integer("hints_used").notNull().default(0),
  answeredAt: timestamp("answered_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("responses_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("responses_attempt_sequence_unique").on(table.attemptId, table.questionVersionId, table.sequence),
  index("responses_attempt_answered_idx").on(table.attemptId, table.answeredAt, table.id),
]);

export const masteryStates = pgTable("mastery_states", {
  workspaceId: uuid("workspace_id").notNull(),
  learnerId: uuid("learner_id").notNull(),
  conceptId: uuid("concept_id").notNull(),
  probability: doublePrecision("probability").notNull(),
  evidenceCount: integer("evidence_count").notNull(),
  lastEvidenceAt: timestamp("last_evidence_at", { withTimezone: true }),
  algorithmVersion: text("algorithm_version").notNull().default("mastery-v1"),
}, (table) => [
  primaryKey({ columns: [table.learnerId, table.conceptId] }),
]);

export const masteryEvents = pgTable("mastery_events", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  learnerId: uuid("learner_id").notNull(),
  conceptId: uuid("concept_id").notNull(),
  responseId: uuid("response_id"),
  beforeProbability: doublePrecision("before_probability").notNull(),
  replayPayload: jsonb("replay_payload"),
  afterProbability: doublePrecision("after_probability").notNull(),
  evidenceWeight: doublePrecision("evidence_weight").notNull(),
  algorithmVersion: text("algorithm_version").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("mastery_events_learner_concept_idx").on(table.learnerId, table.conceptId, table.occurredAt, table.id),
]);

export const errorEvents = pgTable("error_events", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  responseId: uuid("response_id").notNull(),
  conceptId: uuid("concept_id"),
  errorType: text("error_type").notNull(),
  source: text("source").notNull(),
  confidence: doublePrecision("confidence"),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("error_events_response_idx").on(table.responseId, table.createdAt, table.id),
  index("error_events_concept_idx")
    .on(table.workspaceId, table.conceptId, table.createdAt, table.id)
    .where(sql`concept_id IS NOT NULL`),
]);

export const postgresSchema = {
  flashcardDecks,flashcardDeckRequests,flashcards,flashcardVersions,flashcardSources,reviewStates,reviewLogs,
  users,
  authSessions,
  authAccounts,
  authVerifications,
  learners,
  guestSessions,
  workspaces,
  workspaceMembers,
  workspaceShares,
  legacyBankMappings,
  jobs,
  documents,
  documentVersions,
  sourceAssets,
  pages,
  blocks,
  documentRevisions,
  documentRevisionBlocks,
  aiGenerations,
  aiCache,
  aiUsage,
  budgetBuckets,
  aiBudgetLimits,
  aiModelBudgetPolicies,
  aiBudgetAccounts,
  aiBudgetReservations,
  aiBudgetReservationAccounts,
  questionGenerationRequests,
  attempts,
  responses,
  masteryStates,
  masteryEvents,
  errorEvents,
};

// RLS and SECURITY DEFINER access are specified in 0330_language_and_access_region.sql.
export const learnerLanguagePreferences = pgTable('learner_language_preferences', {
  learnerId: uuid('learner_id').primaryKey().references(() => learners.id, {onDelete: 'cascade'}),
  uiLocale: text('ui_locale').notNull(),
  contentLocale: text('content_locale').notNull(),
  updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
});
export const learnerAccessRegions = pgTable('learner_access_regions', {
  learnerId: uuid('learner_id').primaryKey().references(() => learners.id, {onDelete: 'cascade'}),
  countryCode: text('country_code'),
  regionSource: text('region_source'),
  regionObservedAt: timestamp('region_observed_at', {withTimezone: true}),
  uiLocale: text('ui_locale'),
  languageObservedAt: timestamp('language_observed_at', {withTimezone: true}),
});
