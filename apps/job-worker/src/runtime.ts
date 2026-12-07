import {withImageSource} from '@/features/documents/image-source-parser';
import {createOriginalRecovery} from '@/features/learning/original-recovery';
import {createEnhancedOcrService} from '@/features/documents/enhanced-ocr/service';
import {withOcrReviewHandler} from '@/features/documents/enhanced-ocr/review-worker';
import {energyJobHandlers} from '@/features/energy/server';
import {documentParseCapabilityError} from '@/features/documents/parse-router';
import {JobExecutionError} from '@/features/jobs/job-execution-error';
import {queueRuntime,type QueueData} from '@/features/capacity/queue-report';
import {traceJobHandlers} from '@/features/observability/latency-trace';
import {createCoalescedWakeup} from '@/features/jobs/coalesced-wakeup';
import {createSelectivePdfParser} from '@/features/documents/selective-pdf-parser';
import {createTencentOfficePdfConverter,isTencentOfficeDocument} from '@/features/documents/tencent-office-converter';
import {createOriginalAnswerWorker} from '@/features/learning/original-answer-worker';
import {createAnswerQualityWorker} from '@/features/questions/answer-quality-worker';
import {recoverOriginalVisuals} from '@/features/learning/original-visual-recovery';
import {createLearningPreparation} from '@/features/learning/preparation';
import {createTutorWorker} from '@/features/tutoring/worker';
import { createPostgresRuntime } from "@/db/postgres/runtime";
import { createDocumentParseHandler } from "@/features/documents/document-parse-handler";
import { createDocumentParseModule } from "@/features/documents/document-parse";
import { createDocumentIrIndexingModule } from "@/features/documents/document-ir-indexer";
import {DocumentParseError,type DocumentParser } from "@/features/documents/document-parser";
import { createPlainTextParser } from "@/features/documents/plain-text-parser";
import { createDocumentParsePipeline } from "@/features/documents/parse-pipeline";
import { createMarkItDownClient, createPersistentMarkItDownClient, type MarkItDownClient } from "@/features/documents/markitdown/markitdown-client";
import { createBaiduOcrDocumentParser } from "@/features/documents/baidu-ocr/baidu-document-parser";
import { createDocumentParseLedger } from "@/features/documents/parse-ledger";
import { createQuestionGenerationAuditModule } from "@/features/ai/question-generation-audit-module";
import { createExplanationGenerationAuditModule } from "@/features/ai/explanation-generation-audit-module";
import type { ModelProvider } from "@/features/ai/model-provider";
import type {JobHandler} from "@/features/jobs/bullmq-job-worker";
import { createBullMqJobWorker } from "@/features/jobs/bullmq-job-worker";
import { createBullMqJobDispatcher } from "@/features/jobs/bullmq-job-dispatcher";
import { createJobModule } from "@/features/jobs/job-module";
import { createFileScanHandler } from "@/features/security/file-scan-handler";
import { createSourceAssetScanModule } from "@/features/security/source-asset-scan";
import { createMaterialGenerationPipeline } from "@/features/questions/question-generation-pipeline";
import { createQuestionGenerationWorkerInputModule } from "@/features/questions/question-generation-worker-input";
import { createQuestionGenerationWorkerHandler, type QuestionGenerationWorkerModel } from "@/features/questions/question-generation-worker-handler";
import { createWorkerAiQuestionPublicationModule } from "@/features/questions/worker-ai-question-publication-module";
import { createVariantWorkerModule } from "@/features/questions/variant-worker-module";
import { createExplanationGenerationWorkerInputModule } from "@/features/explanations/explanation-generation-worker-input";
import { createExplanationGenerationWorkerHandler } from "@/features/explanations/explanation-generation-worker-handler";
import { createGroundedExplanationPipeline } from "@/features/explanations/grounded-explanation-pipeline";
import { createWorkerGroundedExplanationPublicationModule } from "@/features/explanations/worker-grounded-explanation-publication-module";
import { createS3SourceObjectReader } from "@/features/storage/s3-source-object-reader";
import { createS3StorageAdapter } from "@/features/storage/s3-storage-adapter";
import type { JobWorkerConfig } from "./config";
import type { SourceObjectReader } from "@/features/security/file-scan-handler";
import type { ObjectMetadata, ObjectRef } from "@/features/storage/storage";
import {createFlashcardWorkerModule} from '@/features/flashcards/worker-module';
import {createAudioDocumentParser} from '@/features/audio/audio-document-parser';
import {createAudioJobAuthorization} from '@/features/audio/audio-job-authorization';
import {createS3IrWriter} from '@/features/storage/s3-ir-writer';
import {createSourceRetention} from '@/features/documents/source-retention';
import {createSourceRetentionStorage} from '@/features/storage/source-retention-storage';

export function createJobWorkerRuntime(
  config: JobWorkerConfig,
  onError: (error: Error) => void,
  overrides: {
    storage?: { stat(ref: ObjectRef): Promise<ObjectMetadata> };
    reader?: SourceObjectReader;
    irWriter?: ReturnType<typeof createS3IrWriter>;
    parser?: DocumentParser;
    audioApiKey?:()=>string;
    questionGeneration?: { model: ModelProvider | ((context:{jobId:string;expectedAttempt:number}, database:ReturnType<typeof createPostgresRuntime>)=>ModelProvider); identity: QuestionGenerationWorkerModel;resolve?:()=>{model: ModelProvider | ((context:{jobId:string;expectedAttempt:number}, database:ReturnType<typeof createPostgresRuntime>)=>ModelProvider);identity:QuestionGenerationWorkerModel} };
    variantGeneration?: { model: ModelProvider; identity: {provider:string;model:string} };
    tutoring?: {model:ModelProvider|((context:{jobId:string;expectedAttempt:number},database:ReturnType<typeof createPostgresRuntime>)=>ModelProvider)};
    explanationGeneration?: { model: ModelProvider; identity: QuestionGenerationWorkerModel };
    flashcardGeneration?: {model(context:{jobId:string;expectedAttempt:number},database:ReturnType<typeof createPostgresRuntime>):ModelProvider};
  } = {},
) {
  const database = createPostgresRuntime({ connectionString: config.databaseUrl, maxConnections: config.concurrency + 1 });
  const jobs = createJobModule(database);
  const scans = createSourceAssetScanModule(database);
  const parses = createDocumentParseModule(database);
  const storage = overrides.storage ?? createS3StorageAdapter(config.s3);
  const reader = overrides.reader ?? createS3SourceObjectReader(config.s3);
  const irIndexer = createDocumentIrIndexingModule(database, { reader });
  const irWriter = overrides.irWriter ?? createS3IrWriter(config.s3);
  const ocrMaxPages=config.baiduOcr?.maxPages??config.ocrMaxPages??80;
  const basicOcrParser:DocumentParser = config.baiduOcr?createBaiduOcrDocumentParser({
    client: config.baiduOcr,
    reader,
    writer: irWriter,
    ledger: (target) => createDocumentParseLedger(database, { jobId: target.jobId, expectedAttempt: target.expectedAttempt }),
    maxPages: ocrMaxPages,
  }):{async parse(){throw new DocumentParseError('ocr_not_configured',false);}};
  const enhancedOcr=config.baiduOcr?createEnhancedOcrService({database,reader,writer:irWriter,config:config.baiduOcr}):undefined;
  const ocrParser=enhancedOcr?enhancedOcr.wrap(basicOcrParser):basicOcrParser;
  // 常驻 MarkItDown：只拉起一次 Python 进程并预加载 pdfminer/pdfplumber 等重依赖，
  // 后续解析任务复用同一进程（首任务省掉解释器启动 + 依赖 import，秒级冷启动成本）。
  // MARKITDOWN_PERSISTENT=0 可回退到每个任务一次性子进程的旧模式。
  const markitdownTimeoutMs = config.markitdownTimeoutMs ?? 120_000;
  const markitdownClient: MarkItDownClient & { close?: () => Promise<void> } = process.env.MARKITDOWN_PERSISTENT === "0"
    ? createMarkItDownClient({ timeoutMs: markitdownTimeoutMs })
    : createPersistentMarkItDownClient({ timeoutMs: markitdownTimeoutMs, log: (message) => console.error(message) });
  const nativeParser = createDocumentParsePipeline({
    reader,
    writer: irWriter,
    ocrParser,
    markitdown: markitdownClient,
  });
  const selectivePdf=createSelectivePdfParser({reader,writer:irWriter,ocrParser,markitdown:markitdownClient,maxPages:ocrMaxPages,
    claimPages:(target,pages)=>database.withTenant({learnerId:target.jobId},async tx=>(await tx.query<{pages:number[]}>('SELECT claim_document_ocr_pages_v2($1,$2,$3::integer[]) AS pages',[target.jobId,target.expectedAttempt,pages])).rows[0].pages),
    saveCoverage:(target,coverage)=>database.withTenant({learnerId:target.jobId},async tx=>{await tx.query('SELECT save_document_coverage_v2($1,$2,$3::jsonb)',[target.jobId,target.expectedAttempt,JSON.stringify(coverage)]);}),
  });
  const tencentOfficePdf=config.tencentOffice?createTencentOfficePdfConverter(config.tencentOffice):undefined;
  const officePdf=tencentOfficePdf?createSelectivePdfParser({reader,writer:irWriter,ocrParser,markitdown:markitdownClient,maxPages:ocrMaxPages,preparePdf:tencentOfficePdf,sourceConversion:'tencent_document_preview',
    claimPages:(target,pages)=>database.withTenant({learnerId:target.jobId},async tx=>(await tx.query<{pages:number[]}>('SELECT claim_document_ocr_pages_v2($1,$2,$3::integer[]) AS pages',[target.jobId,target.expectedAttempt,pages])).rows[0].pages),
    saveCoverage:(target,coverage)=>database.withTenant({learnerId:target.jobId},async tx=>{await tx.query('SELECT save_document_coverage_v2($1,$2,$3::jsonb)',[target.jobId,target.expectedAttempt,JSON.stringify(coverage)]);}),
  }):undefined;
  const parser:DocumentParser=overrides.parser??{async parse(target,signal,progress){
    if(target.mimeType==='application/pdf')return selectivePdf.parse(target,signal,progress);
    if(['application/msword','application/vnd.ms-powerpoint','application/vnd.ms-excel'].includes(target.mimeType)){
      if(!officePdf)throw new DocumentParseError('tencent_document_preview_unavailable',false);
      return officePdf.parse(target,signal,progress);
    }
    try{return await (target.mimeType.startsWith('image/')?withImageSource(nativeParser,{reader,writer:irWriter}):nativeParser).parse(target,signal,progress);}catch(error){
      if(isTencentOfficeDocument(target.mimeType)&&officePdf&&error instanceof Error&&'code' in error&&error.code==='document_native_conversion_failed')return officePdf.parse(target,signal,progress);
      throw error;
    }
  }};
  const plainTextParser = createPlainTextParser({ reader, writer: irWriter });
  const audioParser=config.audio?createAudioDocumentParser({apiKey:overrides.audioApiKey??config.audio.apiKey,
    authorize:createAudioJobAuthorization(database),reader,writer:irWriter,
  }):undefined;
  const unavailableJob=(code:string):JobHandler=>async()=>{throw new JobExecutionError(code,{retryable:false});};
  const questionGeneration:JobHandler = overrides.questionGeneration
    ? async(context)=>{
      const generation=overrides.questionGeneration!.resolve?.()??overrides.questionGeneration!;
      return createQuestionGenerationWorkerHandler({
      input: createQuestionGenerationWorkerInputModule(database,reader),
      audit: createQuestionGenerationAuditModule(database),
      pipeline: (context) => {
        const model = typeof generation.model === 'function' ? generation.model(context,database) : generation.model;
        return createMaterialGenerationPipeline({
        sources: { async getSources() { throw new Error("question_generation_worker_must_use_persistent_sources"); } },
        model,
      });
      },
      publisher: createWorkerAiQuestionPublicationModule(database),
      model: generation.identity,
    })(context);}
    : unavailableJob('question_generation_unavailable');
  const explanationGeneration = overrides.explanationGeneration
    ? createExplanationGenerationWorkerHandler({
      input: createExplanationGenerationWorkerInputModule(database),
      audit: createExplanationGenerationAuditModule(database),
      pipeline: createGroundedExplanationPipeline({ model: overrides.explanationGeneration.model }),
      publisher: createWorkerGroundedExplanationPublicationModule(database),
      model: overrides.explanationGeneration.identity,
    })
    : undefined;
  const dispatcher = createBullMqJobDispatcher({ queueName: config.queueName, redisUrl: config.redisUrl });
  const reconcileQueue=async()=>{
    const recoverable=await jobs.recoverable();
    for(const envelope of recoverable)await dispatcher.dispatch(envelope);
  };
  let closed = false;
  // Preparation drives learning batches; create it before the worker so a settled
  // job can immediately advance the next batch instead of waiting for the backup poll.
  const preparation=createLearningPreparation(database,{recoverOriginalVisuals,recoverOriginals:createOriginalRecovery({database,reader,enhanced:enhancedOcr})});
  const preparationWakeup=createCoalescedWakeup(()=>preparation.tick(dispatcher).then(()=>{}),cause=>onError(cause instanceof Error?cause:new Error('learning_preparation_tick_failed')));
  const kickPreparation=()=>{if(!closed)preparationWakeup.kick();};
  const worker = createBullMqJobWorker({
    queueName: config.queueName,
    redisUrl: config.redisUrl,
    jobs,
    handlers: energyJobHandlers(database,traceJobHandlers({
      "file.scan": createFileScanHandler({ scans, storage, reader, dispatcher }),
      "document.parse": withOcrReviewHandler({database,reader,writer:irWriter,enhanced:enhancedOcr,regular:createDocumentParseHandler({
        parses,
        parser,
        resumeNativeParser:nativeParser,
        resumeOcrParser:{async parse(target,signal,progress){
          if(target.mimeType==='application/pdf')return selectivePdf.parse(target,signal,progress);
          if(isTencentOfficeDocument(target.mimeType)&&officePdf)return officePdf.parse(target,signal,progress);
          throw new DocumentParseError('document_parse_recovery_unconfirmed',false);
        }},
        plainTextParser,
        audioParser,
        indexer: irIndexer,
        onIndexedPreview: async () => { await preparation.tick(dispatcher); },
      })}),
      "question.generate": questionGeneration,
      "question.answer": overrides.questionGeneration?createOriginalAnswerWorker(database,overrides.questionGeneration.model):unavailableJob('question_generation_unavailable'),
      "question.validate": overrides.questionGeneration?createAnswerQualityWorker(database,overrides.questionGeneration.model):unavailableJob('question_generation_unavailable'),
      ...(overrides.variantGeneration ? { "question.variant": createVariantWorkerModule({runtime:database,...overrides.variantGeneration}) } : {}),
      ...(explanationGeneration ? { "explanation.generate": explanationGeneration } : {}),
      ...(overrides.tutoring?{"learning.assist":createTutorWorker(database,overrides.tutoring.model)}:{}),
      ...(overrides.flashcardGeneration ? {'flashcards.generate':createFlashcardWorkerModule({runtime:database,model:context=>overrides.flashcardGeneration!.model(context,database)})} : {}),
    }),{beforeEnergy:async(context)=>{
      if(context.job.type!=='document.parse'||!context.job.learnerId)return;
      const mime=(await database.withTenant({learnerId:context.job.learnerId,workspaceId:context.job.workspaceId},tx=>tx.query<{mime_type:string}>('SELECT mime_type FROM source_assets WHERE document_version_id=$1 AND kind=$2 LIMIT 1',[context.job.resourceId,'original']))).rows[0]?.mime_type;
      const code=mime?documentParseCapabilityError(mime,{ocr:!!config.baiduOcr,audio:!!audioParser}):null;
      if(code)throw new JobExecutionError(code,{retryable:false});
    }}),
    leaseSeconds: config.leaseSeconds,
    concurrency: config.concurrency,
    onError,
    // 学习链路的作业一到终态就立刻推进下一批（解析完成→首批出题、首批完成→后续批次）。
    // 轮询只兜底「POST /learning 时 parse 已结束、没有 onSettled 可踢」的缺口，400ms 足够短。
    onSettled:(job)=>{if(['document.parse','question.generate','question.answer'].includes(job.type))kickPreparation();},
  });
  let observation:Promise<unknown>|undefined;
  const observe=()=>{if(closed||observation)return;observation=reconcileQueue().then(()=>database.withTenant({learnerId:'00000000-0000-7000-8000-000000000001'},async tx=>{await tx.query('SELECT sample_capacity_v1()');return (await tx.query<{data:QueueData}>("SELECT console_queue_v1('1h','') AS data")).rows[0].data;})).then(queueRuntime).catch(()=>onError(new Error('queue_observation_unavailable'))).finally(()=>{observation=undefined;});};
  const observationTimer=setInterval(observe,10000);observationTimer.unref();observe();
  const retention=createSourceRetention(database,createSourceRetentionStorage(config.s3));
  let retentionTick:Promise<void>|undefined;
  const timer=setInterval(kickPreparation,400);
  timer.unref();
  const retentionTimer=setInterval(()=>{if(closed||retentionTick)return;retentionTick=retention.tick().catch(()=>onError(new Error('source_retention_retry_pending'))).finally(()=>{retentionTick=undefined;});},60000);
  retentionTimer.unref();
  return {
    markitdownClient,
    waitUntilReady: async () => { await worker.waitUntilReady(); await reconcileQueue(); },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      clearInterval(observationTimer);await observation;
      clearInterval(retentionTimer);
      await retentionTick;
      await preparationWakeup.close();
      await worker.close();
      await dispatcher.close();
      await markitdownClient.close?.();
      await database.close();
    },
  };
}
