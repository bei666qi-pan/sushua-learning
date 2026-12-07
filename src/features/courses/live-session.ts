import {createUtteranceBuffer, pcmToWav, type UtteranceSlice} from './utterance-buffer';
import type {LiveNote} from './live-notes';

export type LiveFlush = {sequence: number; startSeconds: number; endSeconds: number};

export function createLiveSession(options: {
  initialSequence?: number;
  clock: () => number;
  post: (wav: Uint8Array, sequence: number, range?:{startSeconds:number;endSeconds:number}) => Promise<string>;
  onChange: (notes: LiveNote[]) => void;
}) {
  const buffer = createUtteranceBuffer({firstMaxMs: 3000, maxMs: 6000, minSpeechMs: 300, silenceMs: 500});
  let notes: LiveNote[] = [];
  let sequence = options.initialSequence ?? 0;
  let paused = false;
  let closed = false;
  let chain: Promise<void> = Promise.resolve();

  function publish() { options.onChange(notes.map(note => ({...note}))); }
  function enqueue(slice: UtteranceSlice): LiveFlush & {done: Promise<void>} {
    const current = sequence++;
    const startSeconds = slice.startSeconds;
    const endSeconds = startSeconds + slice.durationMs / 1000;
    notes = [...notes, {sequence: current, startSeconds, endSeconds, text: '', status: 'pending'}];
    publish();
    const wav = pcmToWav(slice.pcm);
    let settle: () => void = () => {};
    const done = new Promise<void>(resolve => { settle = resolve; });
    const previous = chain;
    chain = done;
    void previous.then(async () => {
      try {
        const text = (await options.post(wav, current,{startSeconds,endSeconds})).trim().slice(0, 2000);
        notes = text
          ? notes.map(note => note.sequence === current ? {...note, text, status: 'done'} : note)
          : notes.filter(note => note.sequence !== current);
      } catch {
        notes = notes.map(note => note.sequence === current ? {...note, status: 'failed'} : note);
      }
      publish();
    }).finally(settle);
    return {sequence: current, startSeconds, endSeconds, done};
  }
  async function flush() {
    if (closed) return null;
    const slice = buffer.flush();
    if (!slice) return null;
    const queued = enqueue(slice);
    await queued.done;
    return {sequence: queued.sequence, startSeconds: queued.startSeconds, endSeconds: queued.endSeconds};
  }
  return {
    notes: () => notes.map(note => ({...note})),
    push(pcm: Int16Array) {
      if (paused || closed) return;
      const slice = buffer.push(pcm, options.clock());
      if (slice) enqueue(slice);
    },
    flush,
    async pause() { paused = true; await flush(); },
    resume() { if (!closed) paused = false; },
    async finish() {
      closed = true;
      paused = true;
      const slice = buffer.flush();
      if (slice) enqueue(slice);
      await chain;
    },
  };
}

export {createUtteranceBuffer, pcmToWav};
