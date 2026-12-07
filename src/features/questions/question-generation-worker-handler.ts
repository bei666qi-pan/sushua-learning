import {registerGenerationInputs,prepareGenerationOutput} from '@/features/energy/server';
import {QUESTION_OUTPUT_CHARACTERS} from '@/features/energy/usage-server';
import type {HistoricalQuestion} from './semantic-duplicates';
import {allowsQuestionType} from './generation-question-types';
import {measureLatency} from '../observability/latency-trace';
import {acceptsModelReceipt} from '../ai/model-receipt-identity';
import type {GenerationDifficulty} from '../generation/difficulty';
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";

import type { QuestionGenerationAuditFinish, QuestionGenerationAuditStart, BoundQuestionGenerationAuditFinish } from "@/features/ai/question-generation-audit-module";
import type {ModelInvocationReference} from '../ai/model-provider';
import {hashModelGenerationRequest} from '../ai/model-request-hash';
import {questionGenerationModelRequest} from './question-generation-pipeline';
import type {ScopedQuestionTypes} from './generation-question-types';
import type {QuestionGenerationOptions} from './question-generation-pipeline';
import { JobExecutionError, type JobHandler } from "@/features/jobs/bullmq-job-worker";
import type { QuestionGenerationWorkerInput } from "./question-generation-worker-input";
import {parseModelUsage,type ModelUsage} from '../ai/model-usage';
import {ProviderCallFailure,ProviderCallNotSent,ProviderCallRejected,ModelOutcomeUnknown} from '../ai/model-fallback';
import {SettledModelCallFailure} from '../ai/budgeted-model-provider';

type AuthoritativeInput = {
  load(jobId: string): Promise<QuestionGenerationWorkerInput>;
};
type WorkerAudit = {
  start(input: QuestionGenerationAuditStart): Promise<{ status: "started" | "replayed"; generationId: string }>;
  finish(input: QuestionGenerationAuditFinish): Promise<unknown>;
  bindInvocation?(input:Pick<BoundQuestionGenerationAuditFinish,'jobId'|'expectedAttempt'|'generationId'|'invocation'>):Promise<{generationId:string}>;
  finishBound?(input:BoundQuestionGenerationAuditFinish):Promise<unknown>;
};
type WorkerPipeline = {
  generateFromSources(
    request: { documentVersionId: string; maxSourceCharacters: number; requestedCount: number; difficulty?:GenerationDifficulty; excludedQuestions?:string[];excludedQuestionDetails?:HistoricalQuestion[];questionTypes?:ScopedQuestionTypes },
    sources: QuestionGenerationWorkerInput["sources"],
    options?: QuestionGenerationOptions,
  ): Promise<{
    stopReason?:string;
    status: "succeeded" | "partially_succeeded" | "failed_validation" | "insufficient_grounding";
    questions: unknown[];
    rejected: Array<{ index: number; code: string }>;
    provider?: string;
    model?: string;
    requestId?: string;
    usage?: ModelUsage;
    invocation?: ModelInvocationReference;
  }>;
};
type WorkerPublisher = {
  stage?(input:{jobId:string;expectedAttempt:number;generationId:string},result?:unknown):Promise<{result:unknown;generationId:string;auditStatus?:string}|undefined>;
  publishBatch?(input:{jobId:string;expectedAttempt:number;generationId:string;drafts:unknown[]}):Promise<Array<{questionId:string;questionVersionId:string;origin:'ai';version:number}>>;
  publish(input: { jobId: string; expectedAttempt: number; generationId: string; draft: unknown }): Promise<{
    questionId: string;
    questionVersionId: string;
    origin: "ai";
    version: number;
  }>;
};

export type QuestionGenerationWorkerModel = {
  provider: string;
  model: string;
  promptVersion: string;
  fallback?:{provider:string;model:string};
  fallbacks?:Array<{provider:string;model:string}>;
};

/**
 * A deep Worker module that accepts only a claimed job. It obtains the
 * authoritative, source-limited request itself and keeps source text out of
 * progress and checkpoints.
 */
export function createQuestionGenerationWorkerHandler(input: {
  input: AuthoritativeInput;
  audit: WorkerAudit;
  pipeline: WorkerPipeline | ((context:{jobId:string;expectedAttempt:number})=>WorkerPipeline);
  publisher: WorkerPublisher;
  model: QuestionGenerationWorkerModel;
  newId?: () => string;
  now?: () => Date;
}): JobHandler {
  validateModel(input.model);
  const newId = input.newId ?? uuidv7;
  const now = input.now ?? (() => new Date());

  return async ({ job, signal, reportProgress, onCancel }) => {
    let usage:ModelUsage|undefined;
    let boundInvocation:ModelInvocationReference|undefined;
    let auditFinished=false;
    let providerReturned=false;
    let authorReceived=false;
    const resumed = resumedPublications(job.checkpoint);
    const published: Array<{questionId:string;questionVersionId:string}> = resumed.items;
    let publishedCount = resumed.count;
    const savedDrafts=new Set<unknown>();
    const startedAt = now().getTime();
    if (job.type !== "question.generate" || !job.learnerId) {
      throw new JobExecutionError("question_generation_target_mismatch", { retryable: false });
    }

    const authoritative = await measureLatency('generation.input_load',()=>input.input.load(job.id));
    if (authoritative.jobId !== job.id
      || authoritative.workspaceId !== job.workspaceId
      || authoritative.learnerId !== job.learnerId
      || authoritative.documentVersionId !== job.resourceId) {
      throw new JobExecutionError("question_generation_target_mismatch", { retryable: false });
    }

    registerGenerationInputs(authoritative.sources.map(s=>({id:s.documentVersionId+':'+s.blockId,text:s.sourceQuote})));
    const batchMode=authoritative.sources.some(s=>s.generationItems?.length)&&!!input.publisher.publishBatch;
    const provisionalId=(batchMode||job.checkpoint?.generationAuditFinished===true?undefined:generationIdFromCheckpoint(job.checkpoint)) ?? newId();
    const staged=batchMode?await input.publisher.stage?.({jobId:job.id,expectedAttempt:job.attempt,generationId:provisionalId}):undefined;
    const generationId = staged?.generationId ?? provisionalId;
    assertUuid(generationId, "invalid_question_generation_id");
    if(staged?.auditStatus==='succeeded'&&published.length){
      return {checkpoint:job.checkpoint??{},...(published.length<authoritative.requestedCount?{completion:'partially_succeeded' as const}:{})};
    }
    if(!staged?.result)await prepareGenerationOutput(Math.max(QUESTION_OUTPUT_CHARACTERS,authoritative.requestedCount*QUESTION_OUTPUT_CHARACTERS));
    const audit = await input.audit.start({
      jobId: job.id,
      expectedAttempt: job.attempt,
      generationId,
      provider: input.model.provider,
      model: input.model.model,
      promptVersion: input.model.promptVersion,
      inputHash: inputHash(authoritative),
      settings: {
        strictGrounding: true,
        requestedCount: authoritative.requestedCount,
        ...(authoritative.questionTypes?{questionTypes:authoritative.questionTypes}:{}),
        ...(authoritative.excludedQuestions?.length?{excludedQuestions:authoritative.excludedQuestions}:{}),
        ...(authoritative.difficulty===undefined?{}:{difficulty:authoritative.difficulty}),
        maxSourceCharacters: authoritative.maxSourceCharacters,
      },
    });
    if (audit.generationId !== generationId) {
      throw new JobExecutionError("question_generation_audit_mismatch", { retryable: false });
    }
    await reportProgress(
      { phase: "question_generation", percent: 10, messageCode: "question_generation_input_loaded" },
      { generationId, generationAuditFinished:false },
    );

    if (authoritative.sources.length === 0) {
      return fail("insufficient_grounding", false);
    }
    if (signal.aborted) return fail("question_generation_cancelled", false, "cancelled");

    let generated: Awaited<ReturnType<WorkerPipeline["generateFromSources"]>>;
    const expectedInvocationHash=hashModelGenerationRequest(questionGenerationModelRequest(authoritative.requestedCount,authoritative.sources,authoritative.difficulty,authoritative.excludedQuestions,authoritative.questionTypes));
    try {
      const pipeline = typeof input.pipeline==='function' ? input.pipeline({jobId:job.id,expectedAttempt:job.attempt}) : input.pipeline;
      if(staged?.result){
        generated=staged.result as Awaited<ReturnType<WorkerPipeline['generateFromSources']>>;
        if(!acceptsModelReceipt(input.model,generated))throw Error('staged_model_mismatch');
        authorReceived=true;
        if(generated.usage)usage=parseModelUsage(generated.usage);
        if(generated.invocation)await bindInvocation(generated.invocation);
      }else{generated = await pipeline.generateFromSources({
        documentVersionId: authoritative.documentVersionId,
        maxSourceCharacters: authoritative.maxSourceCharacters,
        requestedCount: authoritative.requestedCount,
        ...(authoritative.difficulty===undefined?{}:{difficulty:authoritative.difficulty}),
        ...(authoritative.excludedQuestions?.length?{excludedQuestions:authoritative.excludedQuestions}:{}),
        ...(authoritative.excludedQuestionDetails?.length?{excludedQuestionDetails:authoritative.excludedQuestionDetails}:{}),
        ...(authoritative.questionTypes?{questionTypes:authoritative.questionTypes}:{}),
      }, authoritative.sources, {signal,...(!batchMode?{onValidated:saveValidated}:{}),onGenerated:async(receipt)=>{
        authorReceived=true;
        if(!acceptsModelReceipt(input.model,receipt))
          throw new JobExecutionError('question_generation_model_mismatch',{retryable:false});
        if(receipt.usage!==undefined)usage=parseModelUsage(receipt.usage);
        assertUsageAvailable();
        if(receipt.invocation)await bindInvocation(receipt.invocation);
        await reportProgress({phase:'question_generation',percent:45,messageCode:'question_generation_checking'});
      }});
      }
    } catch (error) {
      // A sent request without a matching receipt must stay unresolved even if
      // earlier questions were published: settling partial would refill it.
      if(input.model.provider!=='local-script'&&(
        error instanceof ModelOutcomeUnknown
        ||signal.aborted&&!(error instanceof ProviderCallNotSent)&&!(error instanceof ProviderCallRejected)&&!(error instanceof SettledModelCallFailure)
        ||
        error instanceof ProviderCallFailure&&!(error instanceof ProviderCallNotSent)&&!(error instanceof ProviderCallRejected)&&(!error.receipt||!acceptsModelReceipt(input.model,{...error.receipt,...(error instanceof SettledModelCallFailure?{invocation:error.invocation}:{})}))
        ||error instanceof Error&&!(error instanceof ProviderCallFailure)&&(['model_budget_unavailable','model_usage_unavailable'].includes(error.message)||isTimeoutFailure(error))
      ))throw new JobExecutionError('question_generation_outcome_unknown',{retryable:false});
      if(published.length && !signal.aborted) return settlePublished();
      if(error instanceof ProviderCallFailure&&error.receipt?.taskType==='question.generate'
        &&acceptsModelReceipt(input.model,{...error.receipt,...(error instanceof SettledModelCallFailure?{invocation:error.invocation}:{})})){
        usage=parseModelUsage(error.receipt.usage);
        if(error instanceof SettledModelCallFailure)await bindInvocation(error.invocation);
        if(signal.aborted)return fail('question_generation_cancelled',false,'cancelled',error.receipt.requestId??null);
        const retryable=['invalid_output','rate_limited','network','timeout','unavailable'].includes(error.code);
        return fail(error.code==='invalid_output'?'question_generation_invalid_output_settled':`question_generation_${error.code}`,retryable,'failed',error.receipt.requestId??null,error.retryAfterMs);
      }
      if(error instanceof ProviderCallFailure&&['budget_exceeded','rate_limited','ai_disabled','authentication'].includes(error.code)){
        const retryable=error.code==='rate_limited'&&!authorReceived;
        if(!retryable&&(usage||boundInvocation||input.model.provider==='local-script'))await finish('failed',false,false,error.code,null);
        throw new JobExecutionError(error.code,{retryable,retryAfterMs:Math.max(15000,error.retryAfterMs??0)});
      }
      if(error instanceof ProviderCallFailure && ['invalid_output','safety_refusal','insufficient_grounding'].includes(error.code)){
        if(error.code==='invalid_output'){
          if(error instanceof ProviderCallNotSent)return fail('question_generation_invalid_output',false,'failed',null);
          // A missing receipt cannot establish that the provider did not charge.
          // Keep the reservation/audit unresolved and do not replay this call.
          throw new JobExecutionError('question_generation_outcome_unknown',{retryable:false});
        }
      }
      if (signal.aborted) return fail("question_generation_cancelled", false, "cancelled");
      if(error instanceof JobExecutionError)throw error;
      if (error instanceof Error && error.message === 'independent_answer_checker_required') {
        return fail('independent_answer_checker_required', false);
      }
      if (error instanceof ProviderCallFailure && error.code === "network") {
        throw new JobExecutionError("question_generation_network", { retryable: true, retryAfterMs: 15000 });
      }
      if (isTimeoutFailure(error)) {
        throw new JobExecutionError("question_generation_timeout", { retryable: true, retryAfterMs: 15000 });
      }
      throw new JobExecutionError("question_generation_provider_failed", { retryable: true });
    }
    if (signal.aborted) return fail("question_generation_cancelled", false, "cancelled", generated.requestId ?? null);
    // 管线返回了带 provider 身份的结果 = 模型确实产出过；此后要求 usage 可计费。
    providerReturned = generated.provider !== undefined || generated.model !== undefined;
    if ((generated.provider !== undefined || generated.model !== undefined) && !acceptsModelReceipt(input.model,generated)) {
      throw new JobExecutionError("question_generation_model_mismatch",{retryable:false});
    }
    if(generated.usage !== undefined) usage=parseModelUsage(generated.usage);
    assertUsageAvailable();
    if(generated.invocation!==undefined)await bindInvocation(generated.invocation);
    if(authoritative.questionTypes){
      const rejected=generated.questions.flatMap((draft,index)=>!draft||typeof draft!=='object'||!allowsQuestionType(authoritative.questionTypes!,(draft as {type?:unknown}).type)?[{index,code:'question_type_not_allowed'}]:[]);
      if(rejected.length){const allowed=generated.questions.filter(draft=>draft&&typeof draft==='object'&&allowsQuestionType(authoritative.questionTypes!,(draft as {type?:unknown}).type));generated={...generated,questions:allowed,rejected:[...generated.rejected,...rejected],status:allowed.length?'partially_succeeded':'failed_validation'};}
    }
    if (generated.status === "insufficient_grounding") return fail("insufficient_grounding", false, "failed", generated.requestId ?? null);
    if (generated.status === "failed_validation" || generated.questions.length === 0) {
      await reportProgress({phase:'question_generation',percent:95,messageCode:'question_generation_checked'},{generationId,generationSummary:{acceptedCount:published.length,rejected:generated.rejected.map(({index,code})=>({index,code})),missingCount:Math.max(0,authoritative.requestedCount-published.length)}});
      // A failed quality check is not evidence that short material cannot produce questions.
      // V2 uses the fixed reserve queue for replacement tasks; no blind retry of the same invalid batch.
      if(generated.stopReason)return fail(generated.stopReason,false,'failed',generated.requestId??null);
      const totalQuotable = authoritative.sources.reduce((n, s) => n + (s.sourceQuote?.length ?? 0), 0);
      const retryable = !batchMode && totalQuotable >= 600;
      return fail("question_generation_validation_failed", retryable, "failed", generated.requestId ?? null);
    }

    async function bindInvocation(ref:ModelInvocationReference){
      if(!ref||ref.schemaVersion!==1||ref.inputHash!==expectedInvocationHash
        ||typeof ref.reservationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ref.reservationId)
        ||!input.audit.bindInvocation||!input.audit.finishBound){
        throw new JobExecutionError('question_generation_invocation_unavailable',{retryable:false});
      }
      const invocation:ModelInvocationReference={schemaVersion:1,reservationId:ref.reservationId,inputHash:expectedInvocationHash};
      if(boundInvocation?.reservationId===invocation.reservationId&&boundInvocation.inputHash===invocation.inputHash)return;
      try{
        const binding=await input.audit.bindInvocation({jobId:job.id,expectedAttempt:job.attempt,generationId,invocation});
        if(binding.generationId!==generationId) throw new Error('binding_mismatch');
      }catch{throw new JobExecutionError('question_generation_invocation_unavailable',{retryable:false});}
      boundInvocation=invocation;
      onCancel?.(async()=>{
        if(!auditFinished) await finish('cancelled',false,false,'question_generation_cancelled',null);
      });
    }
    if(batchMode){
      await input.publisher.stage?.({jobId:job.id,expectedAttempt:job.attempt,generationId},generated);
      assertUsageAvailable();
      let committed:Awaited<ReturnType<NonNullable<WorkerPublisher['publishBatch']>>>;
      try{committed=await measureLatency('generation.publish',()=>input.publisher.publishBatch!({jobId:job.id,expectedAttempt:job.attempt,generationId,drafts:generated.questions}));}
      catch(error){if(error instanceof JobExecutionError)throw error;throw new JobExecutionError('question_generation_publish_failed',{retryable:true});}
      for(const item of committed)if(!published.some(q=>q.questionVersionId===item.questionVersionId))published.push(item);
      publishedCount=published.length;
    }else for (const draft of generated.questions) if(!savedDrafts.has(draft)) await saveValidated(draft);
    const generationSummary={acceptedCount:published.length,rejected:generated.rejected.map(({index,code})=>({index,code})),missingCount:Math.max(0,authoritative.requestedCount-published.length)};
    await reportProgress({phase:'question_generation',percent:95,messageCode:'question_generation_checked'},{generationId,generationSummary});

    async function saveValidated(draft:unknown){
      signal.throwIfAborted();
      if(authoritative.questionTypes&&(!draft||typeof draft!=='object'||!allowsQuestionType(authoritative.questionTypes!,(draft as {type?:unknown}).type)))return;
      assertUsageAvailable();
      if (publishedCount >= authoritative.requestedCount) return;
      // Await the durable transaction before starting another billable check.
      let result: Awaited<ReturnType<WorkerPublisher['publish']>>;
      try{result=await input.publisher.publish({jobId:job.id,expectedAttempt:job.attempt,generationId,draft});}
      catch(error){if(error instanceof JobExecutionError)throw error;throw new JobExecutionError('question_generation_publish_failed',{retryable:true});}
      if(!published.some(q=>q.questionVersionId===result.questionVersionId)){
        published.push({questionId:result.questionId,questionVersionId:result.questionVersionId});
        publishedCount++;
      }
      savedDrafts.add(draft);
      await reportProgress({phase:'question_generation',percent:Math.min(95,10+85*published.length/authoritative.requestedCount),current:published.length,total:authoritative.requestedCount,messageCode:'question_generation_question_saved'},
        {generationId,questionIds:published.map(q=>q.questionId),questionVersionIds:published.map(q=>q.questionVersionId),publishedCount:published.length,requestedCount:authoritative.requestedCount});
    }

    await finish("succeeded", true, true, null, generated.requestId ?? null);
    return publishCheckpoint(generated.status === "partially_succeeded");

    async function settlePublished() {
      const generationSummary={acceptedCount:published.length,rejected:[],missingCount:Math.max(0,authoritative.requestedCount-published.length)};
      try { await finish("succeeded", true, true, null, null); }
      catch { /* published questions stay; missing audit must not restart generate */ }
      return publishCheckpoint(true, generationSummary);
    }

    async function publishCheckpoint(partial:boolean, summary?:{acceptedCount:number;rejected:Array<{index:number;code:string}>;missingCount:number}) {
      const generationSummary=summary??{acceptedCount:published.length,rejected:generated.rejected.map(({index,code})=>({index,code})),missingCount:Math.max(0,authoritative.requestedCount-published.length)};
      const checkpoint = {
        generationId,
        ...(generated?.stopReason?{stopReason:generated.stopReason}:{}),
        questionIds: published.map((item) => item.questionId),
        questionVersionIds: published.map((item) => item.questionVersionId),
        publishedCount,
        generationSummary,
        requestedCount: authoritative.requestedCount,
          ...(authoritative.difficulty===undefined?{}:{difficulty:authoritative.difficulty}),
      };
      await reportProgress({ phase: "question_generation", percent: 100, current: published.length, total: authoritative.requestedCount, messageCode: "question_generation_published" }, checkpoint);
      return {
        checkpoint,
        ...(partial || published.length<authoritative.requestedCount ? { completion: "partially_succeeded" as const } : {}),
      };
    }

    async function fail(
      errorCode: string,
      retryable: boolean,
      status: "failed" | "cancelled" = "failed",
      providerRequestId: string | null = null,
      retryAfterMs?:number,
    ): Promise<never> {
      await finish(status, false, false, errorCode, providerRequestId);
      if(retryable) await reportProgress({phase:"question_generation",percent:95,messageCode:"question_generation_retrying"},{generationId,generationAuditFinished:true});
      throw new JobExecutionError(errorCode, { retryable,...(retryAfterMs?{retryAfterMs}:{} ) });
    }

    async function finish(
      status: "succeeded" | "failed" | "cancelled",
      schemaValid: boolean,
      grounded: boolean,
      errorCode: string | null,
      providerRequestId: string | null,
    ) {
      assertUsageAvailable();
      const usageId = newId();
      assertUuid(usageId, "invalid_question_generation_usage_id");
      try {
        if(boundInvocation){
          await input.audit.finishBound!({jobId:job.id,expectedAttempt:job.attempt,generationId,usageId,
            invocation:boundInvocation,status,schemaValid,grounded,latencyMs:elapsedMilliseconds(now,startedAt),errorCode});
          auditFinished=true;
          return;
        }
        await input.audit.finish({
          jobId: job.id,
          expectedAttempt: job.attempt,
          generationId,
          usageId,
          status,
          schemaValid,
          grounded,
          inputTokens: usage?.inputTokens ?? 0,
          cachedTokens: usage?.cachedTokens ?? 0,
          outputTokens: usage?.outputTokens ?? 0,
          cost: usage?.cost ?? "0",
          currency: usage?.currency ?? "CNY",
          latencyMs: elapsedMilliseconds(now, startedAt),
          providerRequestId,
          errorCode,
          unitRates: usage?.unitRates ?? {},
        });
        auditFinished=true;
      } catch {
        throw new JobExecutionError("question_generation_audit_failed", { retryable: true });
      }
    }

    function assertUsageAvailable(){
      // 只有模型真正返回过（onGenerated 已收到回执）才要求 usage；
      // 管线在调用模型前就返回（如「无可引用内容」的 insufficient_grounding）属于正常免计费路径。
      if((authorReceived||providerReturned) && !usage && input.model.provider!=='local-script'){
        throw new JobExecutionError('question_generation_usage_unavailable',{retryable:false});
      }
    }
  };
}

function inputHash(input: QuestionGenerationWorkerInput) {
  return createHash("sha256").update(canonicalJson({
    documentVersionId: input.documentVersionId,
    maxSourceCharacters: input.maxSourceCharacters,
    requestedCount: input.requestedCount,
    ...(input.questionTypes?{questionTypes:input.questionTypes}:{}),
    ...(input.difficulty===undefined?{}:{difficulty:input.difficulty}),
    sources: input.sources.map((source) => ({
      documentVersionId: source.documentVersionId,
      pageId: source.pageId,
      blockId: source.blockId,
      bbox: source.bbox,
      sourceQuote: source.sourceQuote,
      sourceHash: source.sourceHash,
      ...(source.visualEvidence?{visualEvidence:source.visualEvidence}:{}),
      ...(source.chunkId?{chunkId:source.chunkId,...(source.generationItems===undefined?{}:{generationItems:source.generationItems})}:{}),
    })),
  })).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") throw new Error("invalid_question_generation_input_hash");
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function validateModel(model: QuestionGenerationWorkerModel) {
  for (const value of [model.provider, model.model, model.promptVersion]) {
    if (!value.trim() || value.length > 240 || /[\r\n]/.test(value)) throw new Error("invalid_question_generation_model");
  }
}

function elapsedMilliseconds(now: () => Date, startedAt: number) {
  const milliseconds = now().getTime() - startedAt;
  return Math.max(0, Number.isSafeInteger(milliseconds) ? milliseconds : 0);
}

function generationIdFromCheckpoint(checkpoint: Record<string, unknown> | undefined) {
  if (!checkpoint || checkpoint.generationId === undefined) return undefined;
  if (typeof checkpoint.generationId !== "string") {
    throw new JobExecutionError("invalid_question_generation_checkpoint", { retryable: false });
  }
  assertUuid(checkpoint.generationId, "invalid_question_generation_checkpoint");
  return checkpoint.generationId;
}

function resumedPublications(checkpoint: Record<string, unknown> | undefined) {
  const questionIds = arrayOfStrings(checkpoint?.questionIds);
  const questionVersionIds = arrayOfStrings(checkpoint?.questionVersionIds);
  const items = questionVersionIds.flatMap((questionVersionId, index) => {
    const questionId = questionIds[index];
    return questionId ? [{ questionId, questionVersionId }] : [];
  });
  const declared = checkpoint?.publishedCount;
  const count = items.length || (Number.isSafeInteger(declared) && (declared as number) >= 0 ? declared as number : 0);
  return { items, count };
}

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function assertUuid(value: string, code: string): asserts value is string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new Error(code);
}

/** 识别超时类失败：SDK 的 AbortSignal.timeout 抛 DOMException(TimeoutError)，
 *  本地模型链路则把超时表述成普通 Error（如 teacher_timeout）。两者都是瞬时故障。 */
function isTimeoutFailure(error: unknown): boolean {
  if (error instanceof ProviderCallFailure && error.code === "timeout") return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || error.name === "AbortError") return true;
  return /timeout|timed out|超时/i.test(error.message);
}
