import {localizedFetch as fetch} from '@/i18n/browser';
export type PracticeSource = { source_time_range_ms?:[number,number]; page_number?:number; document_version_id: string; page_id: string; block_id: string; source_quote: string; source_hash: string; relation: 'supports_stem' | 'supports_answer' | 'supports_explanation'; bbox: number[] };
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export async function readPracticeSources(versionId: string, transport: (url: string, init?: RequestInit) => Promise<Response> = fetch, signal?: AbortSignal): Promise<PracticeSource[]> {
  if (!uuid(versionId)) throw new Error('invalid_question_sources');
  const response = await transport(`/api/v1/question-versions/${versionId}/sources`, { signal, cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('question_sources_unavailable');
  const body: unknown = await response.json();
  if (!object(body) || !object(body.data) || body.data.question_version_id !== versionId || !Array.isArray(body.data.items)) throw new Error('invalid_question_sources');
  return body.data.items.map(item => {
    if (!object(item) || !uuid(item.document_version_id) || !uuid(item.page_id) || !uuid(item.block_id)
      || (item.page_number!==undefined&&(!Number.isSafeInteger(item.page_number)||Number(item.page_number)<1))
      || (item.source_time_range_ms!==undefined&&(!Array.isArray(item.source_time_range_ms)||item.source_time_range_ms.length!==2||!item.source_time_range_ms.every(n=>Number.isSafeInteger(n)&&n>=0)||item.source_time_range_ms[1]<=item.source_time_range_ms[0]))
      || typeof item.source_quote !== 'string' || typeof item.source_hash !== 'string' || !/^[a-f0-9]{64}$/i.test(item.source_hash)
      || !['supports_stem', 'supports_answer', 'supports_explanation'].includes(String(item.relation))
      || !Array.isArray(item.bbox) || item.bbox.length !== 4 || !item.bbox.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)
      || item.bbox[0] + item.bbox[2] > 1 || item.bbox[1] + item.bbox[3] > 1) throw new Error('invalid_question_sources');
    return { ...(item.source_time_range_ms?{source_time_range_ms:item.source_time_range_ms as [number,number]}:{}),...(typeof item.page_number==='number'?{page_number:item.page_number}:{}), document_version_id: item.document_version_id, page_id: item.page_id, block_id: item.block_id, source_quote: item.source_quote, source_hash: item.source_hash, relation: item.relation as PracticeSource['relation'], bbox: item.bbox };
  });
}
