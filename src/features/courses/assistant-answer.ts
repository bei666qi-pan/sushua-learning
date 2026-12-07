import type {CourseChatSource} from './model';

export type AssistantAnswerBasis = 'general' | 'mixed';

/** Read presentation metadata without changing historical answer text. */
export function assistantAnswer(text: string, basis?: AssistantAnswerBasis) {
  const marker = /^\s*\[\[basis:(general|mixed)\]\]\s*/.exec(text);
  if (marker) return {text: text.slice(marker[0].length), basis: marker[1] as AssistantAnswerBasis};
  if (['[[basis:general]]','[[basis:mixed]]'].some(marker => marker.startsWith(text.trimStart()))) return {text: '', basis};
  return {text, basis};
}

export function assistantSourceCitation(text: string, sources: CourseChatSource[], index: number) {
  if (sources[index]?.citation) return sources[index].citation!;
  // Early replies saved only the cited sources, without their original numbers.
  const citations = [...new Set([...text.matchAll(/\[资料(\d+)\]/g)].map(match => Number(match[1])))]
    .filter(number => Number.isInteger(number) && number >= 1 && number <= 12).sort((left, right) => left - right);
  return citations.length === sources.length ? citations[index] : index + 1;
}
