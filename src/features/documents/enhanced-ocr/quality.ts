import {hasDuplicatedGlyphs} from '../source-text-quality';
import type {BaiduOcrWord} from '../baidu-ocr/baidu-client';
export const hasDegenerateOcrSpacing=(text:string)=>/(?:\\(?:qquad|quad)\s*){16,}/.test(text);
/** Long decoding loops can look confident in every script. Ordinary repeated
 * terms, zero matrices and unseparated biological sequences are not loops. */
export function hasDegenerateOcrOutput(text:string){
 if(hasDuplicatedGlyphs(text)||hasDegenerateOcrSpacing(text))return true;
 const normalized=text.replace(/\s+/g,' ');
 for(const match of normalized.matchAll(/(.{8,160}?)\1{7,}/gu)){
  const letters=match[1].match(/\p{L}/gu)??[];
  if(match[0].length>=512&&letters.length>=4&&new Set(letters).size>=4&&/[^\p{L}\p{N}]/u.test(match[1]))return true;
 }
 return false;
}
export type OcrQualityPolicy={minChars:number;lowConfidence:number;lowConfidenceRatio:number};
/** Risk signals only: a passing page is not proof of semantic/formula accuracy. */
export function ocrPageRisk(words:BaiduOcrWord[],policy:OcrQualityPolicy):string|null {
 const text=words.map(word=>word.words).join('').replace(/\s/g,'');
 if(!text)return 'empty_output';
 if(text.length<policy.minChars)return 'sparse_output';
 if(hasDegenerateOcrOutput(words.map(word=>word.words).join('\n')))return 'garbled_output';
 if((text.match(/\uFFFD|[\x00-\x08\x0B\x0C\x0E-\x1F]/g)?.length??0)/text.length>0.05)return 'garbled_output';
 const measured=words.filter(word=>Number.isFinite(word.probability?.average));
 const measuredChars=measured.reduce((sum,word)=>sum+word.words.length,0);
 const lowChars=measured.filter(word=>word.probability!.average!<policy.lowConfidence).reduce((sum,word)=>sum+word.words.length,0);
 return measuredChars>0&&lowChars/measuredChars>=policy.lowConfidenceRatio?'low_confidence':null;
}
