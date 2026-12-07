export type ModelGenerationRequest = {
  images?: import("./model-images").ModelImage[];
  schemaVersion: 1;
  taskType: "question.generate" | "question.validate" | "question.variant" | "explanation.generate" | "flashcards.generate";
  responseSchema: unknown;
  input: Record<string, unknown>;
};

export type ModelInvocationReference={schemaVersion:1;reservationId:string;inputHash:string};

export type ModelGenerationResult<T> = {
  object: T;
  provider: string;
  model: string;
  requestId?: string;
  usage?: ModelUsage;
  invocation?: ModelInvocationReference;
  priorFailures?: Array<{code:string;receipt?:import("./model-fallback").ProviderFailureReceipt}>;
};

/** The sole model seam used by generation pipelines. */
export type ModelCallOptions = {signal?: AbortSignal};

export interface ModelProvider {
  generateObject<T>(request: ModelGenerationRequest, options?: ModelCallOptions): Promise<ModelGenerationResult<T>>;
}

type ScriptedResponse = {
  object: unknown;
  provider?: string;
  model?: string;
  requestId?: string;
  usage?: ModelUsage;
};

/**
 * A local-only Adapter for deterministic tests and local integration. It makes
 * no network request and deep-copies both sides of the seam.
 */
export class ScriptedModelProvider implements ModelProvider {
  readonly requests: ModelGenerationRequest[] = [];
  private readonly responses: ScriptedResponse[];

  constructor(responses: ScriptedResponse[]) {
    this.responses = responses.map((response) => clone(response));
  }

  async generateObject<T>(request: ModelGenerationRequest): Promise<ModelGenerationResult<T>> {
    const response = this.responses.shift();
    if (!response) throw new Error("scripted_model_response_missing");
    this.requests.push(clone(request));
    return {
      object: clone(response.object) as T,
      provider: response.provider ?? "local-script",
      model: response.model ?? "fixture",
      ...(response.requestId ? { requestId: response.requestId } : {}),
      ...(response.usage ? {usage:clone(response.usage)} : {}),
    };
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
import type {ModelUsage} from './model-usage';
