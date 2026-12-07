import {measureLatency,recordLatency} from '../observability/latency-trace';
import {publicationMetadataOnly} from './publication-metadata';
import {semanticDuplicateIndices,type HistoricalQuestion} from './semantic-duplicates';
import {difficultyInput,isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import type { ModelProvider, ModelCallOptions, ModelGenerationRequest, ModelInvocationReference } from "@/features/ai/model-provider";
import {hashModelGenerationRequest} from '../ai/model-request-hash';
import {parseModelUsage,type ModelUsage} from '../ai/model-usage';
import {ProviderCallFailure} from '../ai/model-fallback';
import { validateGroundedQuestionDraft } from "./grounded-question-draft-validator";
import {generatedQuestionQuality} from './generated-question-quality';
import { quoteAppearsInSource } from "./source-quote-match";
import {REFERENCED_QUESTION_GENERATION_SCHEMA,TASK_QUESTION_GENERATION_SCHEMA,bindTaskDraft,bindGeneratedSources} from './generated-source-references';
import type { GroundingSource, GroundingSourceRequest } from "./grounding-source-module";
import {isScopedQuestionTypes,scopedQuestionSchema,validShortAnswerRubric,allowsQuestionType,automaticShortAnswerLimit,type ScopedQuestionTypes} from './generation-question-types';

type Actor = { learnerId: string; workspaceId: string };

/**
 * 独立答案校验的有界并发度。校验是每题一次模型调用，串行时总耗时随题数线性叠加，
 * 是出题端到端等待的主导项；预算约束不变（每次调用各自预授权、逐题落库），
 * 在途计费调用上限即此并发度，因此不得改成无界 Promise.all。
 */
const VALIDATION_CONCURRENCY = 4;

/** 触发出题所需的最少「可引用字母数」（跨全部来源累计）。
 * 没有原图附件的图片占位、只有题号的资料无法产出有据题目——提前返回明确语义，
 * 避免一次注定失败的计费调用后以内部错误收场。 */
const MIN_QUOTABLE_CHARACTERS = 12;
const IMAGE_PLACEHOLDER = /!\[[^\]]*\]\([^)]*\)/g;
const LETTER = /\p{L}/gu;

/** 去掉图片占位后剩余的字母数（中文、英文都算；数字/标点不算可引用内容）。 */
function quotableLetters(value: string): number {
  return (value.replace(IMAGE_PLACEHOLDER, " ").match(LETTER) ?? []).length;
}

type GroundingRetriever = {
  getSources(actor: Actor, request: GroundingSourceRequest): Promise<GroundingSource[]>;
};

export type QuestionGenerationRequest = {
  documentVersionId: string;
  maxSourceCharacters: number;
  requestedCount: number;
  difficulty?:GenerationDifficulty;
  excludedQuestions?:string[];
  excludedQuestionDetails?:HistoricalQuestion[];
  questionTypes?:ScopedQuestionTypes;
};

export type QuestionGenerationResult = {
  stopReason?:string;
  status: "succeeded" | "partially_succeeded" | "failed_validation" | "insufficient_grounding";
  questions: unknown[];
  rejected: Array<{ index: number; code: string }>;
  provider?: string;
  model?: string;
  requestId?: string;
  usage?: ModelUsage;
  invocation?: ModelInvocationReference;
};

export type QuestionGenerationOptions = ModelCallOptions & {
  onValidated?: (draft: unknown, index: number) => Promise<void>;
  onGenerated?: (receipt: Pick<QuestionGenerationResult,'provider'|'model'|'requestId'|'usage'|'invocation'>) => Promise<void>;
};

/**
 * A deep generation module: retrieve only allowed sources, send the minimal
 * context through the model seam, and enforce deterministic grounding before a
 * caller can persist any generated question.
 */
export function createQuestionGenerationPipeline(input: {
  sources: GroundingRetriever;
  model: ModelProvider;
  checkAnswer?: (draft: unknown, options?: ModelCallOptions) => Promise<{status: 'agreed'|'disagreed'|'manual_review_required'}>;
}) {
  return {
    async generate(actor: Actor, request: QuestionGenerationRequest, options: QuestionGenerationOptions = {}): Promise<QuestionGenerationResult> {
      options.signal?.throwIfAborted();
      validateRequest(request);
      const sources = await input.sources.getSources(actor, {
        documentVersionId: request.documentVersionId,
        maxCharacters: request.maxSourceCharacters,
      });
      return generateFromSources(request, sources, options);
    },
    async generateFromSources(request: QuestionGenerationRequest, sources: GroundingSource[], options: QuestionGenerationOptions = {}): Promise<QuestionGenerationResult> {
      return generateFromSources(request, sources, options);
    },
  };

  async function generateFromSources(request: QuestionGenerationRequest, sources: GroundingSource[], options: QuestionGenerationOptions): Promise<QuestionGenerationResult> {
    options.signal?.throwIfAborted();
    validateRequest(request);
    if (!sources.every((source) => source.documentVersionId === request.documentVersionId)) {
      throw new Error("source_document_version_mismatch");
    }
    if (!sources.length) return { status: "insufficient_grounding", questions: [], rejected: [] };
    // Text and original-image evidence have separate input requirements.
    if (!sources.some(source=>source.visualEvidence)&&sources.reduce((total, source) => total + quotableLetters(source.sourceQuote), 0) < MIN_QUOTABLE_CHARACTERS) {
      return { status: "insufficient_grounding", questions: [], rejected: [] };
    }

    const modelRequest=questionGenerationModelRequest(request.requestedCount,sources,request.difficulty,request.excludedQuestions,request.questionTypes);
    const expectedInputHash=hashModelGenerationRequest(modelRequest);
    const result = await measureLatency('model.total',()=>input.model.generateObject<{ questions?: unknown }>(modelRequest, {signal:options.signal}));
    options.signal?.throwIfAborted();
    const identity = {
      provider: result.provider,
      model: result.model,
      ...(result.requestId ? { requestId: result.requestId } : {}),
      ...(result.usage !== undefined ? {usage:parseModelUsage(result.usage)} : {}),
      ...(result.invocation !== undefined ? {invocation:parseInvocation(result.invocation,expectedInputHash)} : {}),
    };
    await options.onGenerated?.(identity);
    if (!record(result.object) || !Array.isArray(result.object.questions)) {
      return { status: "failed_validation", questions: [], rejected: [{ index: -1, code: "invalid_generation_output" }], ...identity };
    }

    const validationStarted=performance.now();
    const questions: unknown[] = [];
    const seenPrevious=request.excludedQuestionDetails??[];
    const rejected: Array<{ index: number; code: string }> = [];
    // 校验上下文：块全文（截断）随引文一起给独立校验器，碎片引文不再孤立判断。
    const blockContext=new Map<string,string>();
    for(const source of sources)blockContext.set(source.blockId,[blockContext.get(source.blockId),source.sourceQuote].filter(Boolean).join('\n'));
    // 第一阶段（本地、零成本）：来源绑定 / 形状校验 / 检索范围 / 去重，保持模型给出的顺序。
    const candidates: Array<{ index: number; draft: ReturnType<typeof bindGeneratedSources>; stem: string }> = [];
    const taskMode=sources.some(s=>s.generationItems?.length);
    const seenTasks=new Set<string>();
    const ordered=taskMode?[...result.object.questions].sort((a,b)=>taskOrdinal(a,sources)-taskOrdinal(b,sources)):result.object.questions;
    for (const [index, rawDraft] of ordered.slice(0, taskMode?16:request.requestedCount).entries()) {
      let draft:unknown;
      try{draft=taskMode?bindTaskDraft(rawDraft,sources):bindGeneratedSources(rawDraft,sources);}catch(error){rejected.push({index,code:error instanceof Error&&error.message==='generation_focus_not_supported'?'generation_focus_not_supported':'invalid_generation_item'});continue;}
      if(request.questionTypes&&(!record(draft)||!allowsQuestionType(request.questionTypes,draft.type))){rejected.push({index,code:'question_type_not_allowed'});continue;}
      if(record(draft)&&draft.type==='short_answer'&&!validShortAnswerRubric(draft)){rejected.push({index,code:'insufficient_short_answer_rubric'});continue;}
      const itemId=record(draft)&&record(draft.rubric)?String(draft.rubric.generation_item_id??''):'';
      if(taskMode&&seenTasks.has(itemId)){rejected.push({index,code:'duplicate_generation_item'});continue;}
      options.signal?.throwIfAborted();
      const validation = validateGroundedQuestionDraft(draft);
      if (!validation.ok) {
        rejected.push({ index, code: validation.issues[0].code });
        continue;
      }
      if (!sourcesAreRetrieved(draft, sources)) {
        rejected.push({ index, code: "source_outside_retrieval" });
        continue;
      }
      // Evaluate only the frozen task's own source fragments. A cover mixed
      // with a real teaching paragraph is not treated as metadata-only.
      const citedBlocks=new Set((draft as {sources:Array<{block_id:string}>}).sources.map(source=>source.block_id));
      const sourceContext=taskMode?sources.filter(source=>source.generationItems?.some(item=>item.id===itemId)):sources.filter(source=>citedBlocks.has(source.blockId));
      const questionText=JSON.stringify(record(draft)?{stem:draft.stem,options:draft.options,answer:draft.answer,explanation:draft.explanation}:draft);
      if(sources.some(s=>s.uncertainTerms?.some(t=>questionText.includes(t)))){rejected.push({index,code:'unconfirmed_transcript_term'});continue;}
      if(publicationMetadataOnly(sourceContext.map(source=>source.sourceQuote))){rejected.push({index,code:'document_metadata_question'});continue;}
      const visualSources=sourceContext.filter(source=>source.visualEvidence);
      if(visualSources.length&&record(draft))draft={...draft,rubric:{...(record(draft.rubric)?draft.rubric:{}),evidenceKind:'image',originalFigures:visualSources.map(source=>({key:source.visualEvidence!.objectKey,pageNumber:source.visualEvidence!.pageNumber}))}};
      const quality=generatedQuestionQuality(draft as Record<string,unknown>);
      if(quality){rejected.push({index,code:quality.code});continue;}
      const stem=record(draft)&&typeof draft.stem==='string'?normalizeQuestionStem(draft.stem):'';
      if(seenPrevious.some(other=>sameQuestion(draft,other))||candidates.some(other=>sameQuestion(draft,other.draft))){rejected.push({index,code:'duplicate_question'});continue;}
      if(record(draft)&&draft.type==='short_answer'&&request.questionTypes?.length===4&&candidates.filter(c=>(c.draft as {type?:unknown}).type==='short_answer').length>=automaticShortAnswerLimit(request.requestedCount)){rejected.push({index,code:'short_answer_limit_exceeded'});continue;}
      if(taskMode)seenTasks.add(itemId);
      candidates.push({index,draft,stem});
    }

    // Keep the comparison bounded to short material and preserve partial results
    // if a paid semantic check is slow, unavailable or inconclusive.
    if(sources.reduce((n,source)=>n+source.sourceQuote.length,0)<=4000&&candidates.length){
      const timeout=AbortSignal.timeout(20_000);
      const duplicates=await semanticDuplicateIndices({model:input.model,candidates,previous:request.excludedQuestionDetails??[],signal:options.signal?AbortSignal.any([options.signal,timeout]):timeout}).catch(()=>{options.signal?.throwIfAborted();return new Set<number>();});
      for(let i=candidates.length-1;i>=0;i--)if(duplicates.has(candidates[i].index)){rejected.push({index:candidates[i].index,code:'duplicate_question_semantic'});candidates.splice(i,1);}
    }
    if (!input.checkAnswer) {
      for (const item of candidates) {
        options.signal?.throwIfAborted();
        try { await options.onValidated?.(item.draft, item.index); }
        catch (error) { options.signal?.throwIfAborted(); throw error; }
        questions.push(item.draft);
      }
      rejected.sort((a, b) => a.index - b.index);
      recordLatency('generation.validation',{durationMs:performance.now()-validationStarted});
    if (!questions.length) return { status: "failed_validation", questions: [], rejected, ...identity };
      return { status: rejected.length || questions.length < request.requestedCount ? "partially_succeeded" : "succeeded", questions, rejected, ...identity };
    }

    // 第二阶段：独立答案校验。默认不再阻塞出题；调用方显式传入 checkAnswer 时仍可复核。
    const agreed: Array<{ index: number; draft: unknown; stem: string } | null> = candidates.map(() => null);
    const concurrentRejections: Array<{ index: number; code: string }> = [];
    const failures: Array<{ code: string; index: number }> = [];
    const errors: unknown[] = [];
    // 硬错误（预算耗尽 / 落库失败）发生后，禁止其它 worker 再拉取新候选做计费校验：
    // 并发只允许「已在途」的校验自然收尾并保留其已通过结果，不再新增付费调用（设计 §7.2/§9）。

    let cursor = 0;
    const halted = (): boolean => errors.length > 0;
    const validateOne = async (): Promise<void> => {
      while (cursor < candidates.length && !halted()) {
        const item = candidates[cursor++];
        options.signal?.throwIfAborted();
        let check: Awaited<ReturnType<NonNullable<typeof input.checkAnswer>>>;
        try {
          check = await input.checkAnswer(withBlockContext(item.draft, blockContext), { signal: options.signal });
        } catch (error) {
          options.signal?.throwIfAborted();
          if (error instanceof ProviderCallFailure && ['invalid_output','safety_refusal','insufficient_grounding'].includes(error.code)) {
            failures.push({ code: `independent_answer_${error.code}`, index: item.index });
            continue;
          }
          if(error instanceof Error&&['invalid_candidate_answer','invalid_independent_question','invalid_independent_sources','invalid_independent_solution'].includes(error.message)){
            concurrentRejections.push({index:item.index,code:error.message});continue;
          }
          errors.push(error);
          return;
        }
        options.signal?.throwIfAborted();
        if (check.status !== 'agreed') {
          concurrentRejections.push({ index: item.index, code: `independent_answer_${check.status}` });
          continue;
        }
        agreed[candidates.indexOf(item)] = { index: item.index, draft: item.draft, stem: item.stem };
      }
    };
    await Promise.all(Array.from({ length: Math.min(VALIDATION_CONCURRENCY, candidates.length) }, () => validateOne()));
    rejected.push(...failures.map(f=>({index:f.index,code:f.code})));
    const stopReason=errors.length?(errors[0] instanceof ProviderCallFailure?errors[0].code:errors[0] instanceof Error&&['independent_audit_failed','independent_usage_unavailable','model_budget_unavailable'].includes(errors[0].message)?errors[0].message:'independent_answer_unavailable'):undefined;
    if(stopReason)rejected.push({index:-1,code:stopReason});

    // 组装：顺序与模型给出顺序一致；并发下重复题干仍按「先到先得」去重，与串行语义一致。
    const emittedStems = new Set<string>();
    for (const item of agreed) {
      if (!item) continue;
      if (emittedStems.has(item.stem)) { rejected.push({ index: item.index, code: 'duplicate_question' }); continue; }
      emittedStems.add(item.stem);
      await options.onValidated?.(item.draft,item.index);
      questions.push(item.draft);
    }
    rejected.push(...concurrentRejections);
    rejected.sort((a, b) => a.index - b.index);
    if (!questions.length) return { status: "failed_validation", questions: [], rejected, ...identity,...(stopReason?{stopReason}:{}) };
    return { status: rejected.length || questions.length < request.requestedCount ? "partially_succeeded" : "succeeded", questions, rejected, ...identity,...(stopReason?{stopReason}:{}) };
  }
}

function validateRequest(request: QuestionGenerationRequest) {
  if(request.questionTypes!==undefined&&!isScopedQuestionTypes(request.questionTypes))throw Error('invalid_generation_question_types');
  if(request.difficulty!==undefined&&!isGenerationDifficulty(request.difficulty))throw Error("invalid_generation_difficulty");
  if (!uuidV7(request.documentVersionId)) throw new Error("invalid_question_generation_document_version");
  if (!Number.isSafeInteger(request.maxSourceCharacters) || request.maxSourceCharacters < 1 || request.maxSourceCharacters > 20_000) throw new Error("invalid_question_generation_source_budget");
  if (!Number.isSafeInteger(request.requestedCount) || request.requestedCount < 1 || request.requestedCount > 50) throw new Error("invalid_question_generation_requested_count");
}

// Shape/input validation only. The Worker must still verify the reservation
// against its authoritative Job, attempt, task, provider and settled receipt.
function parseInvocation(value:unknown,inputHash:string):ModelInvocationReference{
  if(!record(value)||Object.keys(value).sort().join(',')!=='inputHash,reservationId,schemaVersion'
    ||value.schemaVersion!==1||!uuidV7(value.reservationId)||value.inputHash!==inputHash){
    throw new Error('invalid_model_invocation');
  }
  return {schemaVersion:1,reservationId:value.reservationId as string,inputHash};
}

/** 校验时把引文所在块的完整文本（截断）一并给独立校验器：
 *  碎片引文脱离上下文容易被误判 disagreed / 依据不足，块全文不改变接地结论，
 *  只让校验器公平地看到题目实际依据的那段原文。 */
const VALIDATION_CONTEXT_CHARACTERS = 2000;
export function withBlockContext(draft: unknown, blockContext: Map<string, string>): unknown {
  if (!record(draft) || !Array.isArray(draft.sources)) return draft;
  return {
    ...draft,
    sources: draft.sources.map((source) => {
      if (!record(source) || typeof source.block_id !== "string" || typeof source.source_quote !== "string") return source;
      const full = blockContext.get(source.block_id);
      if (!full || full.length <= source.source_quote.length) return source;
      return { ...source, context: full.slice(0, VALIDATION_CONTEXT_CHARACTERS) };
    }),
  };
}

export function sourcesAreRetrieved(draft: unknown, retrieved: GroundingSource[]) {
  if (!record(draft) || !Array.isArray(draft.sources)) return false;
  return draft.sources.every((source) => {
    if (!record(source) || typeof source.document_version_id !== "string" || typeof source.page_id !== "string" || typeof source.block_id !== "string" || typeof source.source_hash !== "string" || typeof source.source_quote !== "string") return false;
    const allowed = retrieved.filter((item) => item.documentVersionId === source.document_version_id
      && item.pageId === source.page_id && item.blockId === source.block_id && item.sourceHash === source.source_hash && (item.sourceRepresentation??"text")===(source.source_representation??"text"));
    const quoteText=String(source.source_quote??'');
    const quoteMatched=allowed.some(item=>quoteAppearsInSource(item.sourceQuote,quoteText));
    const valid=allowed.some(item=>quoteAppearsInSource(item.sourceQuote,quoteText)&&boxWithin(source.bbox,item.bbox));
    if(!valid)console.warn(JSON.stringify({event:'question_source_rejected',reason:!allowed.length?'identity_mismatch':!quoteMatched?'quote_mismatch':'bounds_mismatch'}));
    return valid;
  });
}

function copySource(source: GroundingSource,index:number) {
  return {
    source_id:`s${index+1}`,
    text:source.sourceQuote,
    ...(source.uncertainTerms?.length?{uncertain_terms:source.uncertainTerms}:{}),
  };
}

/** Shared wire shape, independently hashed by the Worker before invocation. */
export function questionGenerationModelRequest(requestedCount:number,sources:GroundingSource[],difficulty?:GenerationDifficulty,excludedQuestions?:string[],questionTypes?:ScopedQuestionTypes):ModelGenerationRequest{
  if(questionTypes!==undefined&&!isScopedQuestionTypes(questionTypes))throw Error('invalid_generation_question_types');
  const tasks=[...new Map(sources.flatMap(s=>s.generationItems??[]).map(t=>[t.id,t])).values()].sort((a,b)=>a.ordinal-b.ordinal);
  if(tasks.length&&(tasks.length!==requestedCount||tasks.length>8||sources.reduce((n,s)=>n+s.sourceQuote.length,0)>16000))throw Error('invalid_generation_batch_budget');
  const schema=tasks.length?TASK_QUESTION_GENERATION_SCHEMA:REFERENCED_QUESTION_GENERATION_SCHEMA;
  const request:ModelGenerationRequest={schemaVersion:1,taskType:'question.generate',responseSchema:questionTypes?scopedQuestionSchema(schema,questionTypes!):schema,
    input:{...(sources.some(s=>s.uncertainTerms?.length)?{transcript_instruction:'uncertain_terms 是尚未确认的语音词形。不得猜测正确写法，不得围绕这些词或依赖其含义出题、构造答案或解释；可以少出题。'}:{}),requested_count:requestedCount,...(questionTypes?{question_types:[...questionTypes]}:{}),...difficultyInput(difficulty),sources:sources.map(copySource),...(tasks.length?{items:tasks.map(t=>({generation_item_id:t.id,source_chunk_id:t.chunkId,angle:t.angle,...(t.focus?{focus:t.focus}:{}),source_ids:sources.flatMap((s,i)=>s.generationItems?.some(x=>x.id===t.id)?[`s${i+1}`]:[])}))}:{}),...(excludedQuestions?.length?{excluded_questions:excludedQuestions.slice(-100).map(stem=>stem.slice(0,200))}:{})}};
  if(tasks.length&&JSON.stringify(request).length>48000)throw Error('invalid_generation_serialized_budget');
  const images=sources.flatMap((source,index)=>{
    if(!source.visualEvidence)return [];
    if(!source.imageData)throw Error('image_source_missing');
    return [{sourceId:`s${index+1}`,sha256:source.visualEvidence.sha256,mediaType:'image/png' as const,data:source.imageData}];
  });
  if(images.length)request.images=images;
  return request;
}

function boxWithin(value: unknown, container: [number, number, number, number]) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) return false;
  const [x, y, width, height] = value as [number, number, number, number];
  const [containerX, containerY, containerWidth, containerHeight] = container;
  return x >= containerX && y >= containerY && width > 0 && height > 0 && x + width <= containerX + containerWidth && y + height <= containerY + containerHeight;
}

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function uuidV7(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function normalizeQuestionStem(stem:string){return stem.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');}

function taskOrdinal(draft:unknown,sources:GroundingSource[]):number{return record(draft)?sources.flatMap(s=>s.generationItems??[]).find(t=>t.id===draft.generation_item_id)?.ordinal??999:999;}
function sameQuestion(a:unknown,b:unknown):boolean{
 if(!record(a)||!record(b)||typeof a.stem!=='string'||typeof b.stem!=='string'||a.type!==b.type)return false;
 if(!Array.isArray(a.options)||!Array.isArray(b.options)||!Array.isArray(a.answer)||!Array.isArray(b.answer))return false;
 const stem=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
 return stem(a.stem)===stem(b.stem)&&JSON.stringify(a.options)===JSON.stringify(b.options)&&JSON.stringify(a.answer)===JSON.stringify(b.answer);
}

/** Normal generation performs local checks only; answer review is a separate user-requested job. */
export function createMaterialGenerationPipeline(input:{sources:GroundingRetriever;model:ModelProvider}){
 return createQuestionGenerationPipeline({sources:input.sources,model:input.model});
}
