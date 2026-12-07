import { v7 as uuidv7 } from 'uuid';
import type { CurrentIdentity } from '@/features/auth/current-identity';
import type { createLearnerErrorModule } from './learner-error-module';

export function createLearnerErrorHandler(input: {
  enabled: boolean;
  identity?: { resolve(request: Request): Promise<CurrentIdentity> };
  writer?: ReturnType<typeof createLearnerErrorModule>;
}) {
  return async (request: Request): Promise<Response> => {
    if (!input.enabled) return error(404, 'not_found', 'Not found', false);
    // The UUIDv7 retry key is the persisted event ID, not a transient request token.
    const id = request.headers.get('idempotency-key');
    if (!uuidV7(id)) return error(400, 'invalid_idempotency_key', '需要 UUIDv7 格式的重试标识', false);
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')) return error(415, 'unsupported_media_type', '请提交 JSON 数据', false);
    let body: unknown;
    try { body = await readBody(request); }
    catch (caught) { return caught instanceof Error && caught.message === 'body_too_large'
      ? error(413, 'body_too_large', '错因内容过长', false) : error(400, 'invalid_json', '错因数据格式无效', false); }
    if (!record(body) || Object.keys(body).some((key) => !['workspace_id', 'response_id', 'error_type', 'note'].includes(key))
      || !uuidV7(body.workspace_id) || !uuidV7(body.response_id)
      || typeof body.error_type !== 'string' || !body.error_type.trim() || body.error_type.length > 100
      || (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000))) {
      return error(400, 'invalid_learner_error', '错因参数无效', false);
    }
    let identity: CurrentIdentity | undefined;
    try {
      if (!input.identity || !input.writer) throw new Error('error_api_unavailable');
      identity = await input.identity.resolve(request);
      const result = await input.writer.record({ learnerId: identity.learnerId, workspaceId: body.workspace_id },
        { id, responseId: body.response_id, errorType: body.error_type, note: body.note as string | undefined });
      return cookie(Response.json({ data: { id: result.id, source: 'learner' },
        meta: { request_id: uuidv7(), schema_version: 'sushua.api.v1', idempotent_replay: result.status === 'replayed' },
      }, { status: result.status === 'created' ? 201 : 200 }), identity);
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : '';
      const response = code === 'error_response_not_found' ? error(404, code, '作答不存在或无权访问', false)
        : code === 'response_has_no_error' ? error(409, code, '该作答不属于错题', false)
          : code === 'error_event_idempotency_conflict' ? error(409, code, '同一重试标识不能修改原错因，请创建新记录', false)
            : error(503, 'learner_error_write_failed', '错因暂时无法保存，请稍后重试', true);
      return cookie(response, identity);
    }
  };
}

async function readBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('invalid_json');
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 16384) { await reader.cancel(); throw new Error('body_too_large'); }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}
function uuidV7(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function error(status: number, code: string, message: string, retryable: boolean) { return Response.json({ error: { code, message, retryable }, request_id: uuidv7() }, { status }); }
function cookie(response: Response, identity?: CurrentIdentity) { if (identity?.kind === 'guest') response.headers.append('set-cookie', identity.setCookie); return response; }
