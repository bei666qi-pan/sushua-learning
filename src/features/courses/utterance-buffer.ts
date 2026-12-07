const RATE = 16000;

export type UtteranceSlice = {pcm: Int16Array; startSeconds: number; durationMs: number};

export function pcmToWav(pcm: Int16Array): Uint8Array {
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, text: string) => { for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index); };
  write(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return bytes;
}

function rms(pcm: Int16Array) {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let index = 0; index < pcm.length; index++) sum += pcm[index] * pcm[index];
  return Math.sqrt(sum / pcm.length);
}

/** Collect 16 kHz PCM and cut on silence, a duration cap, or an explicit flush. */
export function createUtteranceBuffer(options?: {minSpeechMs?: number; silenceMs?: number; maxMs?: number; firstMaxMs?: number; minFlushMs?: number; silenceRms?: number}) {
  const minSpeechMs = options?.minSpeechMs ?? 1500;
  const silenceMs = options?.silenceMs ?? 700;
  let maxMs = options?.firstMaxMs ?? options?.maxMs ?? 12000;
  const minFlushMs = options?.minFlushMs ?? 300;
  const silenceRms = options?.silenceRms ?? 500;
  let chunks: Int16Array[] = [];
  let samples = 0;
  let speechSamples = 0;
  let silenceSamples = 0;
  let startSeconds: number | null = null;

  function reset() {
    chunks = [];
    samples = 0;
    speechSamples = 0;
    silenceSamples = 0;
    startSeconds = null;
  }
  function take(force: boolean): UtteranceSlice | null {
    const durationMs = Math.round(samples * 1000 / RATE);
    const speech = speechSamples * 1000 / RATE;
    const quiet = silenceSamples * 1000 / RATE;
    const ready = startSeconds !== null && ((speech >= minSpeechMs && quiet >= silenceMs) || durationMs >= maxMs);
    if (startSeconds === null || (force ? speech < minFlushMs : !ready)) {
      if (force) reset();
      return null;
    }
    const pcm = new Int16Array(samples);
    let offset = 0;
    for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
    const start = startSeconds;
    reset();
    maxMs = options?.maxMs ?? 12000;
    return {pcm, startSeconds: start, durationMs};
  }
  return {
    push(pcm: Int16Array, atSeconds: number) {
      if (!pcm.length || !Number.isFinite(atSeconds)) return null;
      const quiet = rms(pcm) < silenceRms;
      if (startSeconds === null) {
        if (quiet) return null;
        startSeconds = atSeconds;
      }
      chunks.push(pcm);
      samples += pcm.length;
      if (quiet) silenceSamples += pcm.length;
      else { speechSamples += pcm.length; silenceSamples = 0; }
      return take(false);
    },
    flush() { return take(true); },
    reset,
  };
}
