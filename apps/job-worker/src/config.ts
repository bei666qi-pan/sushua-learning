import {s3EndpointConfig} from '../../../src/features/storage/endpoint-config';
import {asrKey} from '@/features/ai/asr-config';
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { readJobQueueName } from "@/features/jobs/queue-config";

type WorkerEnvironment = Readonly<Record<string, string | undefined>>;

export type JobWorkerConfig = {
  databaseUrl: string;
  redisUrl: string;
  queueName: string;
  concurrency: number;
  leaseSeconds: number;
  baiduOcr?: { apiKey: string; secretKey: string; baseUrl: string; timeoutMs: number; maxPages: number; proxyUrl?: string };
  ocrMaxPages?: number;
  tencentOffice?: {secretId:string;secretKey:string;bucket:string;region:string;timeoutMs:number};
  markitdownTimeoutMs?: number;
  s3: { bucket: string; clientConfig: S3ClientConfig };
  audio?: {apiKey:string};
};

export function workerProductionMode(nodeEnv:string|undefined){return nodeEnv!=='development';}

export function readJobWorkerConfig(environment: WorkerEnvironment): JobWorkerConfig {
  const databaseUrl = required(environment, "DATABASE_URL");
  const redisUrl = required(environment, "REDIS_URL");
  validateUrl(databaseUrl, ["postgres:", "postgresql:"], "invalid_worker_config:DATABASE_URL");
  validateUrl(redisUrl, ["redis:", "rediss:"], "invalid_worker_config:REDIS_URL");
  if (required(environment, "STORAGE_DRIVER") !== "s3") throw new Error("invalid_worker_config:STORAGE_DRIVER");
  if ((environment.WORKER_QUEUES?.trim() || "document") !== "document") {
    throw new Error("invalid_worker_config:WORKER_QUEUES");
  }
  const concurrency = integer(environment.WORKER_CONCURRENCY ?? "2", 1, 100, "WORKER_CONCURRENCY");
  const leaseSeconds = integer(environment.WORKER_LEASE_SECONDS ?? "300", 1, 3600, "WORKER_LEASE_SECONDS");
  // OCR 抽样硬上限默认 80（设计 §2.2）。区分「解析页上限(10000)」与「OCR 抽样上限(此值)」。
  const maxPages = Math.min(80, integer(environment.BAIDU_OCR_MAX_PAGES ?? "80", 1, 1000, "BAIDU_OCR_MAX_PAGES"));
  let baiduOcr:JobWorkerConfig['baiduOcr'];
  if(environment.BAIDU_OCR_API_KEY?.trim()||environment.BAIDU_OCR_SECRET_KEY?.trim()){
    const apiKey=required(environment,'BAIDU_OCR_API_KEY'),secretKey=required(environment,'BAIDU_OCR_SECRET_KEY');
    if(!credential(apiKey))throw new Error('invalid_worker_config:BAIDU_OCR_API_KEY');
    if(!credential(secretKey))throw new Error('invalid_worker_config:BAIDU_OCR_SECRET_KEY');
    const baseUrl=environment.BAIDU_OCR_BASE_URL?.trim()||'https://aip.baidubce.com';validateHttpUrl(baseUrl,'BAIDU_OCR_BASE_URL');
    const timeoutMs=integer(environment.BAIDU_OCR_TIMEOUT_MS??'300000',100,1_800_000,'BAIDU_OCR_TIMEOUT_MS'),proxyUrl=environment.BAIDU_OCR_PROXY_URL?.trim()||undefined;
    baiduOcr={apiKey,secretKey,baseUrl,timeoutMs,maxPages,...(proxyUrl?{proxyUrl}:{})};
  }
  const tencentValues=['TENCENT_COS_SECRET_ID','TENCENT_COS_SECRET_KEY','TENCENT_COS_BUCKET','TENCENT_COS_REGION'].map(name=>environment[name]?.trim());
  let tencentOffice:JobWorkerConfig['tencentOffice'];
  if(tencentValues.some(Boolean)){
    const tencentSecretId=required(environment,'TENCENT_COS_SECRET_ID'),tencentSecretKey=required(environment,'TENCENT_COS_SECRET_KEY'),tencentBucket=required(environment,'TENCENT_COS_BUCKET'),tencentRegion=required(environment,'TENCENT_COS_REGION');
    if(!credential(tencentSecretId))throw new Error('invalid_worker_config:TENCENT_COS_SECRET_ID');
    if(!credential(tencentSecretKey))throw new Error('invalid_worker_config:TENCENT_COS_SECRET_KEY');
    if(!/^[a-z0-9][a-z0-9-]{1,62}-[0-9]{5,20}$/.test(tencentBucket))throw new Error('invalid_worker_config:TENCENT_COS_BUCKET');
    if(!/^ap-[a-z]+$/.test(tencentRegion))throw new Error('invalid_worker_config:TENCENT_COS_REGION');
    const timeoutMs=integer(environment.TENCENT_COS_TIMEOUT_MS??'300000',10_000,360_000,'TENCENT_COS_TIMEOUT_MS');
    tencentOffice={secretId:tencentSecretId,secretKey:tencentSecretKey,bucket:tencentBucket,region:tencentRegion,timeoutMs};
  }
  const markitdownTimeoutMs = integer(environment.MARKITDOWN_TIMEOUT_MS ?? "120000", 100, 1_800_000, "MARKITDOWN_TIMEOUT_MS");
  const endpoint = environment.S3_ENDPOINT?.trim();
  if (endpoint) validateUrl(endpoint, ["http:", "https:"], "invalid_worker_config:S3_ENDPOINT");
  const accessKeyId = required(environment, "S3_ACCESS_KEY_ID");
  const secretAccessKey = required(environment, "S3_SECRET_ACCESS_KEY");
  const audioEnabled=environment.WORKER_AUDIO_TRANSCRIPTION??'false';
  if(!['true','false'].includes(audioEnabled))throw new Error('invalid_worker_config:WORKER_AUDIO_TRANSCRIPTION');
  let audio:JobWorkerConfig['audio'];
  // Default off. Enable only for this worker process; do not persist secrets or flip the host-wide default.
  if(audioEnabled==='true'){
    const apiKey=required({...environment,ASR_API_KEY:asrKey(environment)},'ASR_API_KEY');
    if(apiKey.length>4096||/\s/.test(apiKey))throw new Error('invalid_worker_config:ASR_API_KEY');
    audio={apiKey};
  }
  return {
    ...(audio?{audio}:{}),
    databaseUrl,
    redisUrl,
    queueName: readJobQueueName(environment),
    concurrency,
    leaseSeconds,
    ...(baiduOcr?{baiduOcr}:{}),
    ocrMaxPages:maxPages,
    ...(tencentOffice?{tencentOffice}:{}),
    markitdownTimeoutMs,
    s3: {
      bucket: required(environment, "S3_BUCKET"),
      clientConfig: {
        region: required(environment, "S3_REGION"),
        ...s3EndpointConfig(environment),
        credentials: { accessKeyId, secretAccessKey },
      },
    },
  };
}

function required(environment: WorkerEnvironment, name: string) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`missing_worker_config:${name}`);
  return value;
}

function integer(value: string, minimum: number, maximum: number, name: string) {
  if (!/^[0-9]+$/.test(value)) throw new Error(`invalid_worker_config:${name}`);
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`invalid_worker_config:${name}`);
  }
  return parsed;
}

function credential(value: string) {
  return value.length >= 1 && value.length <= 256 && !/[\r\n]/.test(value);
}

function validateUrl(value: string, protocols: string[], code: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(code);
  }
  if (!protocols.includes(url.protocol)) throw new Error(code);
}

function validateHttpUrl(value: string, name: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid_worker_config:${name}`);
  }
  if (!["http:", "https:"].includes(url.protocol)
    || url.username || url.password || url.search || url.hash) {
    throw new Error(`invalid_worker_config:${name}`);
  }
}
