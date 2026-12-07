import {withGenerationLocale} from '@/i18n/generation';
import {withAudioSourceLanguage} from '@/features/audio/source-language-server';
import {JobExecutionError} from './job-execution-error';
import {cleanQueueHistory} from '../capacity/retention';
import {retryDelayMs} from '../capacity/retry';
import {withCapacityWait} from '../capacity/wait';
import {
  DelayedError,
  UnrecoverableError,
  Worker,
  Queue,
  type Job,
} from "bullmq";
import type { JobEnvelope, JobType } from "@sushua/job-contracts";
import { createRedisConnection } from "./bullmq-job-dispatcher";
import type { JobModule, JobSnapshot } from "./job-module";

type ProgressUpdate = {
  phase: string;
  percent: number;
  current?: number;
  total?: number;
  messageCode?: string;
};

export type JobHandlerResult = { checkpoint?: Record<string, unknown>; completion?: "partially_succeeded"; defer?: {delayMs:number;messageCode:string} };

export type JobHandler = (context: {
  job: JobSnapshot;
  signal: AbortSignal;
  /** Close already-started work after persisted cancellation, before terminal state. */
  onCancel?(finalize: () => Promise<void>): void;
  reportProgress(progress: ProgressUpdate, checkpoint?: Record<string, unknown>): Promise<void>;
}) => Promise<JobHandlerResult>;

export {JobExecutionError} from './job-execution-error';

export function resolveGlobalWorkerConcurrency(
  configuredLimit: string | undefined,
  workerConcurrency: number,
): number {
  const globalLimit = Number(configuredLimit ?? workerConcurrency);
  if (!Number.isInteger(globalLimit) || globalLimit < 1 || globalLimit > 100) {
    throw new Error("invalid_global_worker_concurrency");
  }
  return globalLimit;
}

export function safeJobHandlerFailure(job:Pick<JobSnapshot,'id'|'type'>,error:unknown){
  const detail=error as {name?:unknown;message?:unknown;code?:unknown;constraint?:unknown};
  return {
    event:'job_handler_failure',
    jobId:job.id,
    jobType:job.type,
    errorClass:typeof detail?.name==='string'&&/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(detail.name)?detail.name:'unknown',
    reasonCode:typeof detail?.message==='string'&&/^[a-z][a-z0-9_.-]{0,119}$/.test(detail.message)?detail.message:null,
    databaseCode:typeof detail?.code==='string'&&/^[0-9A-Z]{5}$/.test(detail.code)?detail.code:null,
    constraint:typeof detail?.constraint==='string'&&/^[a-z0-9_]{1,120}$/.test(detail.constraint)?detail.constraint:null,
  };
}

export function createBullMqJobWorker(input: {
  queueName: string;
  redisUrl: string;
  jobs: JobModule;
  handlers: Partial<Record<JobType, JobHandler>>;
  leaseSeconds: number;
  concurrency?: number;
  now?: () => Date;
  onError(error: Error): void;
  /**
   * Invoked after a job reaches a terminal state (succeeded / partial / failed /
   * dead-lettered / cancelled), once that state is durable. Lets coordinators
   * advance dependent work immediately instead of waiting for the next poll.
   * Must not throw; retries and delays are not terminal and do not fire it.
   */
  onSettled?(job: JobSnapshot, state: { state: string }): void | Promise<void>;
}) {
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(input.queueName)) throw new Error("invalid_job_queue_name");
  if (!Number.isInteger(input.leaseSeconds) || input.leaseSeconds < 1 || input.leaseSeconds > 3600) {
    throw new Error("invalid_job_lease");
  }
  const concurrency = input.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
    throw new Error("invalid_job_worker_concurrency");
  }
  const now = input.now ?? (() => new Date());
  const {connection,raw}=createRedisConnection(input.redisUrl);
  const queue=new Queue(input.queueName,{connection});
  const globalLimit = resolveGlobalWorkerConcurrency(
    process.env.WORKER_GLOBAL_CONCURRENCY,
    concurrency,
  );
  const worker = new Worker<JobEnvelope, { state: string }>(
    input.queueName,
    async (queueJob, token, signal) => processJob({
      queueJob,
      token,
      signal: signal ?? new AbortController().signal,
      jobs: input.jobs,
      handlers: input.handlers,
      leaseSeconds: input.leaseSeconds,
      now,
      onSettled: input.onSettled,
    }),
    {
      connection,
      concurrency,
      autorun:false,
    },
  );
  worker.on("error", input.onError);

  let closed = false;
  const workerId=crypto.randomUUID();
  let maintenance:Promise<unknown>|undefined;
  const heartbeat=()=>raw.zAdd(`${input.queueName}:workers`,{score:Date.now(),value:workerId});
  const ready=(async()=>{await queue.setGlobalConcurrency(globalLimit);await worker.waitUntilReady();await heartbeat();void worker.run().catch(input.onError);})();
  const pulse=setInterval(()=>{if(!closed)void ready.then(heartbeat).catch(()=>input.onError(new Error('worker_heartbeat_unavailable')));},5000);pulse.unref();
  const clean=setInterval(()=>{if(closed||maintenance)return;maintenance=ready.then(async()=>{await cleanQueueHistory(queue);}).catch(()=>input.onError(new Error('queue_retention_unavailable'))).finally(()=>{maintenance=undefined;});},60000);clean.unref();
  return {
    waitUntilReady: () => ready,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(pulse);clearInterval(clean);
      await ready.catch(()=>{});await maintenance;
      await worker.close();await queue.close();
      await raw.zRem(`${input.queueName}:workers`,workerId).catch(()=>{});
      if(raw.isOpen)await raw.quit().catch(()=>{});
    },
  };
}

async function processJob(input: {
  queueJob: Job<JobEnvelope, { state: string }>;
  token?: string;
  signal: AbortSignal;
  jobs: JobModule;
  handlers: Partial<Record<JobType, JobHandler>>;
  leaseSeconds: number;
  now: () => Date;
  onSettled?(job: JobSnapshot, state: { state: string }): void | Promise<void>;
}): Promise<{ state: string }> {
  if (!input.queueJob.id) throw new UnrecoverableError("invalid_redis_job_id");
  const claim = await input.jobs.claim(input.queueJob.id, input.leaseSeconds);
  if (claim.status === "ignored") return { state: claim.job.state };
  if (claim.status === "not_due") {
    return moveToDelayed(input.queueJob, Date.parse(claim.job.runAfter), input.token);
  }
  if (claim.status === "busy") {
    if (!claim.job.timeoutAt) throw new UnrecoverableError("missing_job_lease");
    return moveToDelayed(input.queueJob, Date.parse(claim.job.timeoutAt), input.token);
  }

  const settled = async (state: string) => {
    try { await input.onSettled?.(claim.job, { state }); } catch { /* best-effort coordination hook */ }
  };

  const handler = input.handlers[claim.job.type];
  if (!handler) {
    const state = (await input.jobs.apply(claim.job.id, claim.job.attempt, { type: "fail", errorCode: "unsupported_job_type" })).state;
    await settled(state);
    throw new UnrecoverableError("unsupported_job_type");
  }

  const lease = createLeaseMonitor({
    jobs: input.jobs,
    job: claim.job,
    leaseSeconds: input.leaseSeconds,
    parentSignal: input.signal,
  });
  let result: JobHandlerResult;
  let handlerError: unknown;
  const cancellationFinalizers: Array<() => Promise<void>> = [];
  let latestProgress:ProgressUpdate=claim.job.progress;
  let waitingCapacity=false;
  const reportCapacity=async(waiting:boolean)=>{
    waitingCapacity=waiting;
    await input.jobs.apply(claim.job.id,claim.job.attempt,{type:'progress',progress:waiting
      ?{...latestProgress,phase:'waiting_capacity',messageCode:'capacity_waiting'}:latestProgress});
  };
  try {
    result = await withCapacityWait(reportCapacity,()=>withGenerationLocale(claim.job.outputLocale,()=>withAudioSourceLanguage(claim.job.audioSourceLanguage,()=>handler({
      job: claim.job,
      signal: lease.signal,
      onCancel: (finalize) => { cancellationFinalizers.push(finalize); },
      reportProgress: async (progress, checkpoint) => {
        latestProgress=progress;
        await input.jobs.apply(claim.job.id, claim.job.attempt, {
          type: "progress",
          progress:waitingCapacity?{...progress,phase:'waiting_capacity',messageCode:'capacity_waiting'}:progress,
          ...(checkpoint ? { checkpoint } : {}),
        });
      },
    }))));
  } catch (error) {
    handlerError = error;
    if(!(error instanceof JobExecutionError))console.error(JSON.stringify(safeJobHandlerFailure(claim.job,error)));
    result = {};
  }

  await lease.stop();
  const control = lease.outcome === "active"
    ? await input.jobs.heartbeat(claim.job.id, claim.job.attempt, input.leaseSeconds)
    : { status: lease.outcome } as const;
  if (control.status === "cancel_requested") {
    for (const finalizer of cancellationFinalizers) await finalizer();
    const cancelled = await input.jobs.apply(claim.job.id, claim.job.attempt, { type: "cancel" });
    await settled(cancelled.state);
    return { state: cancelled.state };
  }
  if (control.status === "lease_lost") return { state: "lease_lost" };
  if (control.status === "heartbeat_failed" || control.status === "worker_stopping") {
    throw new Error(control.status);
  }

  if (handlerError !== undefined) {
    const error = handlerError;
    const executionError = error instanceof JobExecutionError
      ? error
      : new JobExecutionError("job_handler_failed", { retryable: true });
    if (!executionError.retryable) {
      const failed = await input.jobs.apply(claim.job.id, claim.job.attempt, { type: "fail", errorCode: executionError.code });
      await settled(failed.state);
      throw new UnrecoverableError(executionError.code);
    }
    if ((claim.job.failureCount ?? claim.job.attempt-1)+1 >= claim.job.maxAttempts) {
      const deadLettered = await input.jobs.apply(claim.job.id, claim.job.attempt, { type: "dead_letter", errorCode: executionError.code });
      await settled(deadLettered.state);
      throw new UnrecoverableError(executionError.code);
    }
    const retryAt = new Date(input.now().getTime() + retryDelayMs((claim.job.failureCount ?? claim.job.attempt-1)+1,executionError.retryAfterMs));
    await input.jobs.apply(claim.job.id, claim.job.attempt, { type: "retry", errorCode: executionError.code, runAfter: retryAt });
    return moveToDelayed(input.queueJob, retryAt.getTime(), input.token);
  }

  if (result.defer) {
    if (!Number.isInteger(result.defer.delayMs) || result.defer.delayMs < 1000 || result.defer.delayMs > 3600000) throw Error('invalid_job_defer');
    const next=new Date(input.now().getTime()+result.defer.delayMs);
    const deferred=await input.jobs.apply(claim.job.id,claim.job.attempt,{type:'defer',messageCode:result.defer.messageCode,runAfter:next});
    if(deferred.state==='cancelled'){await settled(deferred.state);return {state:deferred.state};}
    return moveToDelayed(input.queueJob,next.getTime(),input.token);
  }
  if (result.completion === "partially_succeeded") {
    const partial = await input.jobs.apply(claim.job.id, claim.job.attempt, {
      type: "partial_succeed",
      ...(result.checkpoint ? { checkpoint: result.checkpoint } : {}),
    });
    await settled(partial.state);
    return { state: partial.state };
  }
  const succeeded = await input.jobs.apply(claim.job.id, claim.job.attempt, {
    type: "succeed",
    ...(result.checkpoint ? { checkpoint: result.checkpoint } : {}),
  });
  await settled(succeeded.state);
  return { state: succeeded.state };
}

type LeaseMonitorOutcome = "active" | "cancel_requested" | "lease_lost" | "heartbeat_failed" | "worker_stopping";

function createLeaseMonitor(input: {
  jobs: JobModule;
  job: JobSnapshot;
  leaseSeconds: number;
  parentSignal: AbortSignal;
}) {
  const controller = new AbortController();
  const intervalMs = Math.max(100, Math.min(5_000, Math.floor(input.leaseSeconds * 1_000 / 3)));
  let outcome: LeaseMonitorOutcome = "active";
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();

  const abort = (next: LeaseMonitorOutcome) => {
    if (outcome !== "active") return;
    outcome = next;
    controller.abort(new Error(`job_${next}`));
  };
  const onParentAbort = () => abort("worker_stopping");
  if (input.parentSignal.aborted) onParentAbort();
  else input.parentSignal.addEventListener("abort", onParentAbort, { once: true });

  const schedule = () => {
    if (stopped || outcome !== "active") return;
    timer = setTimeout(() => {
      inFlight = input.jobs.heartbeat(input.job.id, input.job.attempt, input.leaseSeconds)
        .then((heartbeat) => {
          if (heartbeat.status !== "active") abort(heartbeat.status);
        })
        .catch(() => abort("heartbeat_failed"))
        .finally(schedule);
    }, intervalMs);
  };
  schedule();

  return {
    signal: controller.signal,
    get outcome() { return outcome; },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      input.parentSignal.removeEventListener("abort", onParentAbort);
      await inFlight;
    },
  };
}

async function moveToDelayed(
  job: Job<JobEnvelope, { state: string }>,
  timestamp: number,
  token?: string,
): Promise<never> {
  if (!Number.isFinite(timestamp)) throw new UnrecoverableError("invalid_job_schedule");
  await job.moveToDelayed(timestamp, token);
  throw new DelayedError();
}
