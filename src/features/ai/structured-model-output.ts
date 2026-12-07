import {validateGroundedQuestionBody} from '../questions/grounded-question-draft-validator';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Extract a JSON value from model text. Does not rewrite string contents
 * (source_quote must stay byte-identical). Only unwraps fences, surrounding
 * prose, and trailing commas outside strings. */
export function parseStructuredModelText(text:string):unknown{
  const trimmed=text.trim();
  if(!trimmed)return undefined;
  const candidates=[trimmed];
  const fenced=trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if(fenced?.[1])candidates.push(fenced[1].trim());
  const start=trimmed.indexOf('{');
  const end=trimmed.lastIndexOf('}');
  if(start>=0&&end>start)candidates.push(trimmed.slice(start,end+1));
  for(const candidate of candidates){
    const parsed=tryParseJson(candidate);
    if(parsed!==undefined)return parsed;
    // Consume quoted strings first so comma-like punctuation in source text is preserved.
    const stripped=candidate.replace(/"(?:[^"\\]|\\[\s\S])*"|,(\s*[}\]])/g,
      (token,closing:string|undefined)=>closing===undefined?token:closing);
    if(stripped!==candidate){
      const recovered=tryParseJson(stripped);
      if(recovered!==undefined)return recovered;
    }
  }
  return undefined;
}

function tryParseJson(text:string):unknown{
  try{return JSON.parse(text);}catch{return undefined;}
}

const QUESTION_KEYS=['source_chunk_id','generation_item_id','type','stem','options','answer','rubric','explanation','difficulty','cognitive_level','chapter','confidence','sources'] as const;
const SOURCE_REF_KEYS=['source_id','source_quote','relation'] as const;
const OPTION_KEYS=['id','text'] as const;

function pick(value:Record<string,unknown>,keys:readonly string[]):Record<string,unknown>{
  const out:Record<string,unknown>={};
  for(const key of keys){
    if(!Object.hasOwn(value,key))continue;
    const item=value[key];
    if(item===null||item===undefined)continue;
    out[key]=item;
  }
  return out;
}

function compactSource(value:unknown):unknown{
  if(!record(value))return value;
  return pick(value,SOURCE_REF_KEYS);
}

function compactOption(value:unknown):unknown{
  if(!record(value))return value;
  return pick(value,OPTION_KEYS);
}

function compactQuestion(value:unknown):unknown{
  if(!record(value))return value;
  const question=pick(value,QUESTION_KEYS);
  if(Array.isArray(question.options))question.options=question.options.map(compactOption);
  if(Array.isArray(question.sources))question.sources=question.sources.map(compactSource);
  return question;
}

function referenced(value:unknown):boolean{
  return Array.isArray(value)&&value.length>=2&&value.every(source=>record(source)
    &&typeof source.source_id==='string'&&/^s[1-9][0-9]*$/.test(source.source_id)
    &&typeof source.source_quote==='string'&&source.source_quote.trim().length>0
    &&['supports_stem','supports_answer','supports_explanation'].includes(String(source.relation)))
    &&['supports_stem','supports_answer'].every(relation=>value.some(source=>record(source)&&source.relation===relation));
}

/** Keep schema-valid questions; drop chatter / sibling junk so one bad item
 * cannot invalidate an otherwise usable batch. */
export function recoverReferencedGeneration(value:unknown):unknown{
  if(typeof value==='string')value=parseStructuredModelText(value);
  if(!record(value)||!Array.isArray(value.questions))return value;
  const kept=value.questions.map(compactQuestion).filter(question=>record(question)
    &&validateGroundedQuestionBody(Object.fromEntries(Object.entries(question).filter(([key])=>!['source_chunk_id','generation_item_id'].includes(key)))).ok&&referenced(question.sources));
  return {questions:kept};
}

export function recoverStructuredObject(value:unknown):unknown{
  if(typeof value==='string'){
    const parsed=parseStructuredModelText(value);
    return parsed===undefined?value:recoverStructuredObject(parsed);
  }
  if(record(value)&&Array.isArray(value.questions))return recoverReferencedGeneration(value);
  return value;
}
