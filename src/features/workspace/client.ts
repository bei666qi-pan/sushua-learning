import {learningFetch} from '@/features/auth/learning-session';
export type WorkspaceListItem = {
  readyCount?:number;cardCount?:number;processingState?:string|null;processingError?:string|null;documentVersionId?:string|null;
  id: string;
  slug: string;
  title: string;
  visibility: "private" | "link" | "public";
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class WorkspaceApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "WorkspaceApiError";
  }
}

export function createWorkspaceClient(fetcher: FetchLike = learningFetch) {
  return {
    async listWithIdentity(signal?:AbortSignal) {
      const response = await fetcher('/api/v1/workspaces', {method:'GET', cache:'no-store', credentials:'same-origin',signal:signal??AbortSignal.timeout(120_000)});
      const body = await response.json();
      if(!response.ok || !Array.isArray(body?.data?.items)) throw new WorkspaceApiError('暂时无法读取学习资料，请重试。', body?.error?.code ?? 'request_failed', response.status);
      return {items:body.data.items as WorkspaceListItem[], learnerId: typeof body.meta?.learner_id === 'string' ? body.meta.learner_id as string : undefined, identityKind: body.meta?.identity_kind === 'user' ? 'user' as const : 'guest' as const};
    },
    async list(): Promise<WorkspaceListItem[]> {
      const envelope = await request<{ items: WorkspaceListItem[] }>(fetcher, "/api/v1/workspaces", { method: "GET" });
      return envelope.items;
    },

    create(
      input: { title: string; visibility: WorkspaceListItem["visibility"] },
      idempotencyKey = crypto.randomUUID(),
    ): Promise<WorkspaceListItem> {
      return request(fetcher, "/api/v1/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify(input),
      });
    },

    async claim(workspaceId: string, idempotencyKey = crypto.randomUUID()): Promise<{ status: string; learner_id: string }> {
      const result=await request<{status:string;learner_id:string;from_learner_id?:string;workspace_id?:string}>(fetcher, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/claim`, {
        method: "POST",
        headers: { "idempotency-key": idempotencyKey },
      });
      if(result.from_learner_id&&typeof indexedDB!=='undefined')await (await import('../annotations/provider')).acceptAnnotationClaim(result);
      return result;
    },
  };
}

async function request<T>(fetcher: FetchLike, url: string, init: RequestInit): Promise<T> {
  const response = await fetcher(url, init);
  const body = await response.json().catch(() => null) as {
    data?: T;
    error?: { code?: string; message?: string; details?: unknown };
  } | null;
  if (!response.ok || !body?.data) {
    throw new WorkspaceApiError(
      body?.error?.message || "请求失败，请稍后重试",
      body?.error?.code || "request_failed",
      response.status,
      body?.error?.details,
    );
  }
  return body.data;
}
