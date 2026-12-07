export type TranscriptTopic = {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  sourceFingerprint: string;
  manualTitle?: boolean;
  manualBoundary?: boolean;
};

export type TopicSpan = {startMs: number; endMs: number; text: string; sourceFingerprint: string};
export type LiveTopicInput = {
  afterMs: number; throughMs: number; spans: TopicSpan[]; topics: TranscriptTopic[];
  policy?: {pace: 'coarse'|'balanced'|'fine'; guidance: string};
  revision?: number; summary?: string;
  pending?: TranscriptTopic & {observedThroughMs: number};
};

export const LIVE_TOPIC_SCHEMA = {
  type: 'array', maxItems: 8,
  items: {
    type: 'object', additionalProperties: false, required: ['title', 'sourceIndex'],
    properties: {title: {type: 'string', minLength: 1, maxLength: 48}, sourceIndex: {type: 'integer', minimum: 0}},
  },
};

/** Closed headings are immutable. Only the trailing topic can gain new text. */
export function parseLiveTopics(value: unknown, input: LiveTopicInput, workId: string): TranscriptTopic[] {
  if (!Array.isArray(value) || value.length > 8) throw Error('topic_output_invalid');
  const topics = input.topics.map(topic => ({...topic}));
  let previousIndex = -1;
  for (const item of value) {
    if (!item || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 48 ||
        !Number.isInteger(item.sourceIndex) || item.sourceIndex <= previousIndex || !input.spans[item.sourceIndex]) throw Error('topic_output_invalid');
    previousIndex = item.sourceIndex;
    const span = input.spans[item.sourceIndex], current = topics.at(-1);
    if (current && span.startMs <= current.startMs) throw Error('topic_output_invalid');
    if (!current && span !== input.spans[0]) throw Error('topic_output_invalid');
    if (current) current.endMs = span.startMs;
    topics.push({id: `${workId}:${span.startMs}`, title: item.title.trim(), startMs: span.startMs,
      endMs: input.throughMs, sourceFingerprint: span.sourceFingerprint});
  }
  if (!topics.length) throw Error('topic_output_invalid');
  topics.at(-1)!.endMs = Math.max(topics.at(-1)!.endMs, input.throughMs);
  return topics;
}

type TranscriptLine = {sequence: number; startMs: number; endMs?: number; text: string; state?: string};
export type TranscriptGroup<T extends TranscriptLine> = {id: string; title: string; startMs: number; endMs: number; lines: T[]};

/** Time anchors survive post-class source reindexing. Unstructured history stays readable. */
export function groupTranscriptLines<T extends TranscriptLine>(lines: T[], topics: TranscriptTopic[]): TranscriptGroup<T>[] {
  const groups: TranscriptGroup<T>[] = [];
  const ordered = [...topics].sort((left, right) => left.startMs - right.startMs);
  let topicIndex = -1;
  for (const line of lines) {
    while (ordered[topicIndex + 1]?.startMs <= line.startMs) topicIndex++;
    const topic = ordered[topicIndex];
    const startMs = topic?.startMs ?? lines[0].startMs;
    const id = topic?.id ?? `transcript:${startMs}`;
    let group = groups.at(-1);
    if (group?.id !== id) {
      group = {id, title: topic?.title ?? '', startMs: topic?.startMs ?? line.startMs, endMs: line.endMs ?? line.startMs, lines: []};
      groups.push(group);
    }
    group!.lines.push(line);
    group!.endMs = Math.max(group!.endMs, line.endMs ?? line.startMs);
  }
  return groups;
}

export function transcriptParagraphs<T extends TranscriptLine>(lines: T[]): T[][] {
  const paragraphs: T[][] = [];
  let characters = 0;
  for (const line of lines) {
    const previous = paragraphs.at(-1)?.at(-1);
    const pending = !line.text || line.state === 'failed';
    if (!previous || pending !== (!previous.text || previous.state==='failed') || line.state==='failed' && previous.state!=='failed' || characters >= 220 ||
        (characters >= 64 && /[。！？.!?][”’"']?$/.test(previous.text.trim())) ||
        previous.endMs !== undefined && line.startMs - previous.endMs >= 2000) {
      paragraphs.push([]); characters = 0;
    }
    paragraphs.at(-1)!.push(line);
    characters += line.text.length;
  }
  return paragraphs;
}
