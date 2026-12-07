export type ClassroomSelection = {
  kind: 'transcript';
  from: number;
  to: number;
  quote: string;
} | {
  kind: 'organized';
  editId: string;
  from: number;
  to: number;
  quote: string;
} | {
  kind: 'summary';
  summaryId: string;
  from: number;
  to: number;
  quote: string;
};

export const compactClassroomText = (text: string) => text.replace(/\s+/g, ' ').trim();

export function parseClassroomSelection(value: unknown): ClassroomSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_request');
  const selection = value as Record<string, unknown>;
  const {kind, from, to, quote} = selection;
  if (!['transcript', 'summary','organized'].includes(String(kind)) ||
      !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      Number(from) < 0 || Number(to) > 2147483647 || Number(to) < Number(from) || Number(to) - Number(from) > 100 ||
      typeof quote !== 'string' || !quote.trim() || quote.length > 2000 ||
      !Object.keys(selection).every(key => ['kind', 'from', 'to', 'quote', ...(kind === 'summary' ? ['summaryId'] : kind==='organized'?['editId']:[])].includes(key))) {
    throw Error('invalid_request');
  }
  if(kind==='organized'){
    if(from!==0||to!==0||typeof selection.editId!=='string'||!/^[a-f\d]{8}-[a-f\d]{4}-[47][a-f\d]{3}-[89ab][a-f\d]{12}$/i.test(selection.editId))throw Error('invalid_request');
    return {kind,editId:selection.editId,from:0,to:0,quote:quote.trim()};
  }
  if (kind === 'summary') {
    if (typeof selection.summaryId !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-[47][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(selection.summaryId)) throw Error('invalid_request');
    return {kind, summaryId: selection.summaryId, from: Number(from), to: Number(to), quote: quote.trim()};
  }
  return {kind: 'transcript', from: Number(from), to: Number(to), quote: quote.trim()};
}
