import {COURSE_LIMITS} from './progressive-model';
import {classroomTranscriptText} from '@/features/audio/asr-text';
export type LiveNote = {
  sequence: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  status: 'pending' | 'done' | 'failed';
};

export type ClassMarker = {
  id: string;
  type: 'important' | 'question';
  seconds: number;
  text: string;
  sequence?: number;
};

export type StoredLiveLine = {
  sequence: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  important: boolean;
  question: boolean;
};

export type ClassContext = {
  title: string;
  notebookId?: string;
  marks: ClassMarker[];
  materialVersionIds: string[];
  liveTranscript?: StoredLiveLine[];
};

const PLACEHOLDERS = new Set(['', '重点', '这里没听懂', '正在转写…']);

export function clipMarkerText(text: string) {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length <= 200 ? trimmed : trimmed.slice(0, 200);
}

function roundSeconds(value: number) {
  return Math.round(Math.min((COURSE_LIMITS.durationMs/1000+120), Math.max(0, value)) * 10) / 10;
}

function latestSpoken(notes: LiveNote[], except?: number) {
  return [...notes].reverse().find(note => note.status === 'done' && note.text.trim() && note.sequence !== except);
}

export function bindLiveMark(input: {
  type: ClassMarker['type'];
  seconds: number;
  flushed: {sequence: number; startSeconds: number; endSeconds: number} | null;
  notes: LiveNote[];
}): Omit<ClassMarker, 'id'> {
  const flushedLine = input.flushed ? input.notes.find(note => note.sequence === input.flushed!.sequence) : undefined;
  const line = flushedLine?.status === 'done' && flushedLine.text.trim() ? flushedLine : latestSpoken(input.notes, input.flushed?.sequence);
  const seconds = Math.min((COURSE_LIMITS.durationMs/1000), Math.max(0, line?.startSeconds ?? input.flushed?.startSeconds ?? input.seconds));
  const sequence = line?.sequence ?? (flushedLine ? input.flushed?.sequence : undefined);
  let text = input.type === 'important' ? '重点' : '这里没听懂';
  if (line?.text.trim()) text = clipMarkerText(line.text);
  else if (flushedLine?.status === 'pending') text = '正在转写…';
  return {type: input.type, seconds, text, ...(sequence === undefined ? {} : {sequence})};
}

export function fillMarkerText(markers: ClassMarker[], notes: LiveNote[]): ClassMarker[] {
  let changed = false;
  const next = markers.map(marker => {
    if (!PLACEHOLDERS.has(marker.text)) return marker;
    const note = marker.sequence === undefined ? undefined : notes.find(line => line.sequence === marker.sequence);
    if (note?.status === 'pending') return marker;
    const spoken = note?.status === 'done' && note.text.trim()
      ? note
      : marker.text === '正在转写…' ? latestSpoken(notes) : undefined;
    if (!spoken) {
      const fallback = marker.type === 'important' ? '重点' : '这里没听懂';
      if (marker.text === '正在转写…') {
        changed = true;
        return {...marker, text: fallback};
      }
      return marker;
    }
    const text = clipMarkerText(spoken.text);
    if (text === marker.text && marker.sequence === spoken.sequence) return marker;
    changed = true;
    return {...marker, text, seconds: spoken.startSeconds, sequence: spoken.sequence};
  });
  return changed ? next : markers;
}

export function toggleImportant(markers: ClassMarker[], note: LiveNote, id: string): ClassMarker[] {
  const existing = markers.find(marker => marker.type === 'important' && marker.sequence === note.sequence);
  if (existing) return markers.filter(marker => marker.id !== existing.id);
  return [...markers, {id, type: 'important', seconds: note.startSeconds, text: note.text.trim() ? clipMarkerText(note.text) : '正在转写…', sequence: note.sequence}];
}

function rank(note: LiveNote, markers: ClassMarker[]) {
  return (markers.some(marker => marker.type === 'important' && marker.sequence === note.sequence) ? 2 : 0)
    + (markers.some(marker => marker.type === 'question' && marker.sequence === note.sequence) ? 1 : 0);
}

export function liveTranscriptPayload(notes: LiveNote[], markers: ClassMarker[]): StoredLiveLine[] {
  const done = notes.filter(note => note.status === 'done' && note.text.trim());
  const marked = done.filter(note => rank(note, markers) > 0);
  const rest = done.filter(note => rank(note, markers) === 0);
  const selected = [...marked, ...rest.slice(-Math.max(0, 400 - marked.length))].sort((a, b) => a.sequence - b.sequence).slice(0, 400);
  return selected.map(note => {
    const startSeconds = roundSeconds(note.startSeconds);
    const endSeconds = Math.max(roundSeconds(note.endSeconds), roundSeconds(startSeconds + 0.1));
    return {
      sequence: note.sequence,
      startSeconds,
      endSeconds,
      text: note.text.trim().slice(0, 2000),
      important: markers.some(marker => marker.type === 'important' && marker.sequence === note.sequence),
      question: markers.some(marker => marker.type === 'question' && marker.sequence === note.sequence),
    };
  });
}

export function validLiveTranscript(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 400) return false;
  return value.every(line => {
    if (!line || typeof line !== 'object') return false;
    const row = line as Record<string, unknown>;
    return typeof row.startSeconds === 'number' && Number.isFinite(row.startSeconds) && row.startSeconds >= 0 && row.startSeconds <= (COURSE_LIMITS.durationMs/1000)
      && typeof row.endSeconds === 'number' && Number.isFinite(row.endSeconds) && row.endSeconds > row.startSeconds && row.endSeconds <= (COURSE_LIMITS.durationMs/1000+120)
      && typeof row.text === 'string' && row.text.trim().length > 0 && row.text.length <= 2000
      && Number.isInteger(row.sequence) && (row.sequence as number) >= 0 && (row.sequence as number) <= 7200
      && typeof row.important === 'boolean' && typeof row.question === 'boolean';
  });
}

function promptLines(value: unknown) {
  if (!Array.isArray(value)) return [];
  const lines = value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.text !== 'string') return [];
    const text=classroomTranscriptText(row.text);
    if (!text) return [];
    return [{
      sequence: Number.isInteger(row.sequence) ? row.sequence : 0,
      text: text.slice(0, 500),
      important: row.important === true,
      question: row.question === true,
    }];
  });
  return lines.sort((a, b) => Number(b.important) - Number(a.important) || Number(b.question) - Number(a.question) || Number(a.sequence) - Number(b.sequence)).slice(0, 80);
}

export function classroomNoteContext(recording: {title: string; body: {marks?: unknown; liveTranscript?: unknown}}): string {
  const marks = Array.isArray(recording.body.marks) ? recording.body.marks.slice(0, 200) : [];
  return `课堂名称：${recording.title}。用户标记（秒数对应录音）：${JSON.stringify(marks)}。课堂实时转写：${JSON.stringify(promptLines(recording.body.liveTranscript))}。请优先整理标记的重点、疑问与对应转写，以及易错点。`;
}

export function restoreLiveNotes(value: unknown): LiveNote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (!Number.isInteger(row.sequence) || typeof row.text !== 'string' || !row.text.trim() || typeof row.startSeconds !== 'number' || typeof row.endSeconds !== 'number') return [];
    return [{sequence: row.sequence as number, startSeconds: row.startSeconds, endSeconds: row.endSeconds, text: row.text.slice(0, 2000), status: 'done' as const}];
  }).slice(0, 400);
}
