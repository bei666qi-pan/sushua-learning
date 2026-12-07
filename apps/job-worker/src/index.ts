import {startCountryDatabaseUpdates} from '../../../src/features/engagement/geoip-updater';
import {audioApiKey} from '@/features/audio/mimo-audio';
import {startDataWorker} from '../../../src/features/data-management/worker';
import {startLibraryEmbeddingWorker} from '../../../src/features/tutoring/library-embeddings';
import {startCourseWorker} from '../../../src/features/courses/worker';
import {providerEnvironment} from '../../../src/features/ai/provider-settings';
import {createProductionWorkerModels} from './production-models';
import { readJobWorkerConfig,workerProductionMode } from "./config";
import { createJobWorkerRuntime } from "./runtime";
import {warmupMarkItDown} from './parse-warmup';
import nextEnv from '@next/env';
import {Pool} from 'pg';
import {assertTutorBudgetReadiness} from '../../../src/features/ai/tutor-budget-readiness';
import {closeJobDispatcherServer} from '../../../src/features/jobs/dispatcher-server';
import {closeCapacityRedis} from '../../../src/features/capacity/server';

const production=workerProductionMode(process.env.NODE_ENV);
// The standalone worker is launched outside Next.js, so it must load the same
// local environment before resolving encrypted provider settings and routing.
nextEnv.loadEnvConfig(process.cwd(),!production,{info(){},error(){}});
const environment=providerEnvironment(process.env);
const config=readJobWorkerConfig(environment);
const readinessPool=new Pool({connectionString:config.databaseUrl,max:1});
try{await assertTutorBudgetReadiness(readinessPool,environment);}finally{await readinessPool.end();}

const runtime = createJobWorkerRuntime(config, (error) => {
  console.error("job_worker_runtime_error", error?.message ?? error);
  if (error?.stack) console.error(error.stack);
},{...createProductionWorkerModels(process.env),audioApiKey});

await runtime.waitUntilReady();
const courseWorker=startCourseWorker();
const dataWorker=startDataWorker();
const countryDatabaseUpdates=startCountryDatabaseUpdates();
const embeddingWorker=startLibraryEmbeddingWorker();

// 解析预热：常驻模式下这次极小转换会顺带拉起 daemon（Python 启动即预加载
// pdfminer/pdfplumber 等重依赖），此后所有解析任务都在热进程上执行。
// 尽力而为：失败只记一行告警，不影响 worker 启动与任务处理。
void warmupMarkItDown({ client: runtime.markitdownClient, log: (message) => console.error(message) });

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  countryDatabaseUpdates.close();
  await dataWorker.close();
  await embeddingWorker.close();
  await courseWorker.close();
  await runtime.close();
  await Promise.all([closeJobDispatcherServer(),closeCapacityRedis()]);
}

process.once("SIGTERM", () => { void stop(); });
process.once("SIGINT", () => { void stop(); });
