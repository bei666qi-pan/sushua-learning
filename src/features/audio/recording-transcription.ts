import {currentUsageWork} from '@/features/energy/server';
import {prepareMediaUsage} from '@/features/energy/usage-server';
import {requireEnergyQuantity} from '@/features/energy/server';
import {createHash} from 'node:crypto';
import {normalizeRecording} from './normalize-recording';
import {transcribeMediaWav} from './media-transcription';
import type {AudioTranscript} from './audio-transcript';

type Input={content:Buffer;scanStatus:string;aiConsent:boolean;apiKey:string;signal?:AbortSignal};
type Options=Parameters<typeof normalizeRecording>[1]&{recognize?:NonNullable<Parameters<typeof transcribeMediaWav>[1]>['recognize'];cache?:Pick<NonNullable<Parameters<typeof transcribeMediaWav>[1]>,'read'|'write'>};
/** One worker-facing entry point. Scan status must come from persisted source metadata,
 * not a browser field. Conversion and recognition share the task cancellation signal.
 */
export async function transcribeRecording(input:Input,options:Options={}):Promise<{sourceSha256:string;normalizedSha256:string;transcript:AudioTranscript}>{
 if(!input.aiConsent)throw new Error('asr_consent_required');
 const normalized=await normalizeRecording(input,options);
 input.signal?.throwIfAborted();
 await requireEnergyQuantity(normalized.durationMs);
 if(currentUsageWork())await prepareMediaUsage(currentUsageWork()!,normalized.durationMs);
 const transcript=await transcribeMediaWav({wav:normalized.wav,apiKey:input.apiKey,aiConsent:input.aiConsent,signal:input.signal},{...options.cache,recognize:options.recognize});
 return {sourceSha256:createHash('sha256').update(input.content).digest('hex'),normalizedSha256:createHash('sha256').update(normalized.wav).digest('hex'),transcript};
}
