import {visibleCharacters} from '@/features/energy/usage-v2';
import {isEnergyUnlimited} from '@/features/energy/server';
import {receiveProgressiveSlice} from './progressive-api';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createHash} from 'node:crypto';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {normalizedWavDuration} from '@/features/audio/audio-wav';
import {audioApiKey} from '@/features/audio/mimo-audio';
import {transcribeMinimaxSlice} from '@/features/audio/minimax-asr-client';
import {transcribeAudio} from '@/features/audio/asr-router';
import {readCourseBody} from './request-body';
import type {CourseActor} from './store';
import {classroomTranscriptText} from '@/features/audio/asr-text';

const SESSION_LIMIT_MS = 3_600_000;
const DAILY_LIMIT_MS = 7_200_000;
const sessionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asrApiKey(explicit?: string) {
  if (explicit !== undefined) return explicit.trim();
  return audioApiKey();
}

/** One spoken slice. Replay of the same bytes does not call ASR again. */
export async function liveTranscript(request: Request, actor: CourseActor, deps: {recognize?: (wav: Buffer) => Promise<string>; apiKey?: string} = {}) {
  if (request.method !== 'POST') throw Error('invalid_request');
  if(isFeatureEnabled('course_progressive_learning')&&request.headers.has('x-recording-start-ms'))return receiveProgressiveSlice(request,actor);
  const session = new URL(request.url).searchParams.get('session');
  const sequenceHeader = request.headers.get('x-recording-sequence');
  const sequence = Number(sequenceHeader);
  const mime = request.headers.get('content-type')?.split(';')[0]?.trim();
  if (!session || !sessionPattern.test(session) || sequenceHeader === null || !sequenceHeader.trim() || !Number.isInteger(sequence) || sequence < 0 || sequence > 7200 || mime !== 'audio/wav') throw Error('invalid_request');
  const wav = await readCourseBody(request, 700000);
  if (!wav.length) throw Error('invalid_request');
  const durationMs = normalizedWavDuration(wav, 20000);
  const hash = createHash('sha256').update(wav).digest('hex');
  const runtime=getPostgresServerRuntime();
  const admission=await runtime.withTenant(actor, async tx => {
    await requireSiteOrTaskConsent(tx, actor.learnerId, undefined);
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`live-transcript:${actor.learnerId}`]);
    const existing = (await tx.query<{sha256: string; text_content: string; duration_ms: number}>(
      'SELECT sha256, text_content, duration_ms FROM course_live_slices WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3 AND sequence=$4',
      [actor.workspaceId, actor.learnerId, session, sequence],
    )).rows[0];
    if (existing) {
      if (existing.sha256 !== hash) throw Error('idempotency_conflict');
      return {text: existing.text_content, replayed: true, durationMs: existing.duration_ms};
    }
    const sessionTotal = Number((await tx.query<{total: string}>(
      'SELECT coalesce(sum(duration_ms),0)::text AS total FROM course_live_slices WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3',
      [actor.workspaceId, actor.learnerId, session],
    )).rows[0]?.total ?? 0);
    const dailyTotal = Number((await tx.query<{total: string}>(
      "SELECT coalesce(sum(duration_ms),0)::text AS total FROM course_live_slices WHERE learner_id=$1 AND created_at>=date_trunc('day',now())",
      [actor.learnerId],
    )).rows[0]?.total ?? 0);
    if (sessionTotal + durationMs > SESSION_LIMIT_MS || (!await isEnergyUnlimited(tx)&&dailyTotal + durationMs > DAILY_LIMIT_MS)) throw Error('live_transcript_quota_exceeded');
    if (!deps.recognize) {
      const key=asrApiKey(deps.apiKey);if(!key||key.length>4096||/\s/.test(key))throw Error('asr_config_invalid');
    }
    await tx.query('SELECT energy_live_begin_v1($1,$2,$3,$4)',[session,sequence,hash,durationMs]);
    return null;
  });
  if(admission)return {...admission,text:classroomTranscriptText(admission.text)};
    const recognize = deps.recognize ?? (async (bytes: Buffer) => {
      const apiKey = asrApiKey(deps.apiKey);
      if (!apiKey || apiKey.length > 4096 || /\s/.test(apiKey)) throw Error('asr_config_invalid');
      const input={wav:bytes,apiKey,aiConsent:true,signal:request.signal};
      return (await (deps.apiKey===undefined?transcribeAudio(input,{timed:false}):transcribeMinimaxSlice(input))).text;
    });
  try {
    await runtime.withTenant(actor,tx=>tx.query('SELECT assert_learner_access_v1($1)',[actor.learnerId]));
    const text = (await recognize(wav)).trim().slice(0, 2000);
    return await runtime.withTenant(actor,async tx=>{
    await tx.query(
      'INSERT INTO course_live_slices(workspace_id,learner_id,session_key,sequence,sha256,text_content,duration_ms) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [actor.workspaceId, actor.learnerId, session, sequence, hash, text, durationMs],
    );
    await tx.query("SELECT set_config('app.energy_output_chars',$1,true)",[String(visibleCharacters(text))]);
    await tx.query('SELECT energy_live_finish_v1($1,$2)',[session,sequence]);
    return {text:classroomTranscriptText(text), replayed: false, durationMs};
    });
  }catch(error){
    await runtime.withTenant(actor,tx=>tx.query('SELECT energy_live_finish_v1($1,$2)',[session,sequence])).catch(()=>{});
    throw error;
  }
}
