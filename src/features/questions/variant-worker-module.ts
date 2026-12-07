import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider} from '../ai/model-provider';
import {createVariantAuditModule} from '../ai/variant-audit-module';
import {createAuditedVariantPipeline} from './audited-variant-pipeline';
import {createVariantWorkerInput} from './variant-worker-input';
import {createVariantWorkerHandler} from './variant-worker-handler';
import {createVariantPublicationModule} from './variant-publication-module';

/** Persistent input, all three audit stages and atomic publication share one runtime. */
export function createVariantWorkerModule(input:{runtime:PostgresRuntime;model:ModelProvider;identity:{provider:string;model:string}}) {
  return createVariantWorkerHandler({
    input:createVariantWorkerInput(input.runtime),
    pipeline:context=>createAuditedVariantPipeline({model:input.model,identity:input.identity,audit:createVariantAuditModule(input.runtime,context)}),
    publisher:createVariantPublicationModule(input.runtime),
  });
}
