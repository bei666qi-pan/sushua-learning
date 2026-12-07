import { v7 as uuidv7 } from 'uuid';
import type { CurrentIdentity } from '@/features/auth/current-identity';
import type { ReadQuestion } from './question-read-module';

export function createQuestionVersionHandler(input: {
  enabled?: boolean;
  identity?: { resolve(request: Request): Promise<CurrentIdentity> };
  read?: (actor: { learnerId: string; userId?: string }, versionId: string) => Promise<ReadQuestion>;
}) {
  return async (request: Request, versionId: string): Promise<Response> => {
    if (!input.enabled) return failure(404, 'not_found', false);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId)) return failure(400, 'invalid_question_version_id', false);
    if (!input.identity || !input.read) throw new Error('question_version_dependencies_unavailable');
    const identity = await input.identity.resolve(request);
    const expected = request.headers.get('x-expected-learner-id');
    if (expected && expected !== identity.learnerId) return failure(409, 'learner_changed', false);
    const headers = new Headers({ 'cache-control': 'no-store' });
    if (identity.kind === 'guest') headers.set('set-cookie', identity.setCookie);
    try {
      const question = await input.read({ learnerId: identity.learnerId, ...(identity.kind === 'user' ? { userId: identity.userId } : {}) }, versionId);
      if (question.versionId !== versionId) throw new Error('question_version_mismatch');
      return Response.json({ data: {
        id: question.id, workspace_id: question.workspaceId, version_id: question.versionId,
        version: question.version, type: question.type, status: question.status,
        stem: question.stem, options: question.options, ...(question.chapter ? { chapter: question.chapter } : {}),
      }, meta: { request_id: uuidv7(), schema_version: 'sushua.api.v1', learner_id: identity.learnerId } }, { headers });
    } catch (caught) {
      const missing = caught instanceof Error && caught.message === 'question_version_not_found';
      return failure(missing ? 404 : 503, missing ? 'question_version_not_found' : 'question_version_read_failed', !missing, headers);
    }
  };
}

function failure(status: number, code: string, retryable: boolean, headers?: Headers) {
  return Response.json({ error: { code, message: status === 409 ? '学习身份已变化，请切回原账号。' : status === 404 ? '题目版本不可用' : '题目版本暂时无法读取', retryable }, request_id: uuidv7() }, { status, headers });
}
