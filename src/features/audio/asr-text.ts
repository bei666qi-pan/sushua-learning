// MiMo's reference decoder removes these language and text-channel control tokens.
// Keep this allowlist narrow so lesson examples such as <div> and x < 3 survive.
const controlTokens = ['<chinese>', '<english>', '<|empty|>', '<|eot|>', '<|eostm|>'];
const classroomFillers = /[嗯呃啊哦噢唔]|\b(?:en|uh|um|erm|hm|hmm|mhm|yeah|yep|ok|okay)\b/giu;
const fillerSeparators = /^[\s\p{P}]*$/u;

export function cleanAsrText(text: string, streaming = false): string {
 let result = text;
 for (const token of controlTokens) result = result.replaceAll(token, '');
 if (streaming) {
  const start = result.lastIndexOf('<');
  if (start >= 0 && controlTokens.some(token => token.startsWith(result.slice(start)))) {
   result = result.slice(0, start);
  }
 }
 return result.trim();
}

/** Reading and learning projection. Keep the original recognition for source recovery. */
export function classroomTranscriptText(text: string, streaming = false): string {
 const cleaned = cleanAsrText(text, streaming);
 // Normalize only for matching so substantive speech keeps its original wording.
 const normalized = cleaned.normalize('NFKC').toLowerCase();
 const remaining = normalized.replace(classroomFillers, '');
 return remaining !== normalized && fillerSeparators.test(remaining) ? '' : cleaned;
}
