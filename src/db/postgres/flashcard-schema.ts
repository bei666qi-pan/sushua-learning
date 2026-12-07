import {doublePrecision,integer,jsonb,pgTable,primaryKey,smallint,text,timestamp,uuid} from 'drizzle-orm/pg-core';

// SQL migration owns composite FK, RLS and immutable-history triggers.
const at=(name:string)=>timestamp(name,{withTimezone:true});
export const flashcardDecks=pgTable('flashcard_decks',{
  id:uuid('id').primaryKey(),workspaceId:uuid('workspace_id').notNull(),title:text('title').notNull(),
  createdAt:at('created_at').notNull().defaultNow(),deletedAt:at('deleted_at'),
});
export const flashcardDeckRequests=pgTable('flashcard_deck_requests',{
  workspaceId:uuid('workspace_id').notNull(),learnerId:uuid('learner_id').notNull(),clientKey:text('client_key').notNull(),
  requestHash:text('request_hash').notNull(),deckId:uuid('deck_id').notNull(),result:jsonb('result').notNull(),
  createdAt:at('created_at').notNull().defaultNow(),
},table=>[primaryKey({columns:[table.workspaceId,table.learnerId,table.clientKey]})]);
export const flashcards=pgTable('flashcards',{
  id:uuid('id').primaryKey(),workspaceId:uuid('workspace_id').notNull(),deckId:uuid('deck_id').notNull(),
  type:text('type').notNull(),origin:text('origin').notNull(),status:text('status').notNull().default('draft'),
  currentVersionId:uuid('current_version_id'),createdAt:at('created_at').notNull().defaultNow(),deletedAt:at('deleted_at'),
});
export const flashcardVersions=pgTable('flashcard_versions',{
  id:uuid('id').primaryKey(),workspaceId:uuid('workspace_id').notNull(),flashcardId:uuid('flashcard_id').notNull(),
  version:integer('version').notNull(),front:text('front').notNull(),back:text('back').notNull(),
  cloze:jsonb('cloze'),formulaLatex:text('formula_latex'),aiGenerationId:uuid('ai_generation_id'),createdAt:at('created_at').notNull().defaultNow(),
});
export const flashcardSources=pgTable('flashcard_sources',{
  workspaceId:uuid('workspace_id').notNull(),flashcardVersionId:uuid('flashcard_version_id').notNull(),
  documentVersionId:uuid('document_version_id').notNull(),blockId:uuid('block_id').notNull(),
  sourceQuote:text('source_quote').notNull(),sourceHash:text('source_hash').notNull(),
},table=>[primaryKey({columns:[table.flashcardVersionId,table.blockId,table.sourceHash]})]);
export const reviewStates=pgTable('review_states',{
  workspaceId:uuid('workspace_id').notNull(),learnerId:uuid('learner_id').notNull(),flashcardId:uuid('flashcard_id').notNull(),
  revision:integer('revision').notNull().default(0),due:at('due').notNull(),lastReview:at('last_review'),
  stability:doublePrecision('stability').notNull().default(0),difficulty:doublePrecision('difficulty').notNull().default(0),
  elapsedDays:integer('elapsed_days').notNull().default(0),scheduledDays:integer('scheduled_days').notNull().default(0),
  learningSteps:integer('learning_steps').notNull().default(0),reps:integer('reps').notNull().default(0),
  lapses:integer('lapses').notNull().default(0),state:smallint('state').notNull().default(0),
  fsrsVersion:text('fsrs_version').notNull(),parametersHash:text('parameters_hash').notNull(),
},table=>[primaryKey({columns:[table.learnerId,table.flashcardId]})]);
export const reviewLogs=pgTable('review_logs',{
  id:uuid('id').primaryKey(),workspaceId:uuid('workspace_id').notNull(),learnerId:uuid('learner_id').notNull(),
  flashcardId:uuid('flashcard_id').notNull(),flashcardVersionId:uuid('flashcard_version_id').notNull(),clientKey:text('client_key').notNull(),
  rating:smallint('rating').notNull(),reviewedAt:at('reviewed_at').notNull(),fsrsVersion:text('fsrs_version').notNull(),
  parametersHash:text('parameters_hash').notNull(),parameters:jsonb('parameters').notNull(),
  beforeState:jsonb('before_state').notNull(),afterState:jsonb('after_state').notNull(),schedulerLog:jsonb('scheduler_log').notNull(),
  createdAt:at('created_at').notNull().defaultNow(),
  requestHash:text('request_hash'),revision:integer('revision'),
});
