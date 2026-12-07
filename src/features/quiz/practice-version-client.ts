const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function loadPracticeVersion(input: {
  workspaceId: string; versionId: string; signal?: AbortSignal;
  read(url: string, init?: RequestInit): Promise<unknown>;
}): Promise<Record<string, unknown>> {
  input.signal?.throwIfAborted();
  if (!uuid(input.workspaceId) || !uuid(input.versionId)) throw new Error('invalid_practice_version');
  const body = await input.read(`/api/v1/question-versions/${input.versionId}`, { signal: input.signal });
  input.signal?.throwIfAborted();
  if (!record(body) || !record(body.data) || !record(body.meta) || body.meta.schema_version !== 'sushua.api.v1'
    || body.data.workspace_id !== input.workspaceId || body.data.version_id !== input.versionId) throw new Error('invalid_practice_version');
  // Answers remain behind the existing owner/editor review boundary. The public
  // version payload stays answer-free, including immutable historical versions.
  let review: unknown;
  try { review=await input.read(`/api/v1/question-versions/${input.versionId}/review`,{signal:input.signal}); }
  catch(error) { input.signal?.throwIfAborted(); if(record(error)&&error.status===404)return body.data; throw error; }
  input.signal?.throwIfAborted();
  if(!record(review)||!record(review.data)||review.data.workspaceId!==input.workspaceId||review.data.versionId!==input.versionId
    ||!Array.isArray(review.data.answer)||!review.data.answer.every(x=>typeof x==='string'))throw Error('invalid_practice_solution');
  return {...body.data,answer:review.data.answer,rubric:review.data.rubric,explanation:review.data.explanation};
}
