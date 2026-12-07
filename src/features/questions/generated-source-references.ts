import {bindShortAnswerEvidence} from './generation-question-types';
import {GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,validateGroundedQuestionBody} from './grounded-question-draft-validator';
import type {GroundingSource} from './grounding-source-module';
import {exactSourceQuote,normalizeQuoteWhitespace} from './source-quote-match';

/** The model selects excerpts. Tenant identity, hashes and coordinates never come from model text. */
const sourceReferenceSchema={type:'object',additionalProperties:false,required:['source_id','source_quote','relation'],properties:{source_id:{type:'string',pattern:'^s[1-9][0-9]*$'},source_quote:{type:'string',minLength:1,maxLength:5000},relation:{enum:['supports_stem','supports_answer','supports_explanation']}}};
export const REFERENCED_QUESTION_GENERATION_SCHEMA={type:'object',additionalProperties:false,required:['questions'],properties:{questions:{type:'array',minItems:1,maxItems:50,items:{...GROUNDED_QUESTION_DRAFT_JSON_SCHEMA,properties:{...GROUNDED_QUESTION_DRAFT_JSON_SCHEMA.properties,sources:{type:'array',minItems:2,maxItems:100,items:sourceReferenceSchema}}}}}};
const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function references(value:unknown):value is Array<{source_id:string;source_quote:string;relation:string}>{
 return Array.isArray(value)&&value.length>=2&&value.length<=100&&value.every(source=>record(source)&&Object.keys(source).length===3&&typeof source.source_id==='string'&&/^s[1-9][0-9]*$/.test(source.source_id)&&typeof source.source_quote==='string'&&source.source_quote.trim().length>0&&source.source_quote.length<=5000&&['supports_stem','supports_answer','supports_explanation'].includes(String(source.relation)))&&['supports_stem','supports_answer'].every(relation=>value.some(source=>source.relation===relation));
}
export function validReferencedGeneration(value:unknown):boolean{
 return record(value)&&Object.keys(value).length===1&&Array.isArray(value.questions)&&value.questions.length>=1&&value.questions.length<=50&&value.questions.every(question=>validateGroundedQuestionBody(question).ok&&record(question)&&references(question.sources));
}
export function bindGeneratedSources(draft:unknown,sources:GroundingSource[]):unknown{
 draft=bindShortAnswerEvidence(draft);
 if(!record(draft)||!references(draft.sources))return draft;
 const bound=draft.sources.map(reference=>{
  const source=sources[Number(reference.source_id.slice(1))-1];
  if(!source)return reference;
  return {...(source.sourceRepresentation ? {source_representation:source.sourceRepresentation} : {}),document_version_id:source.documentVersionId,page_id:source.pageId,block_id:source.blockId,bbox:[...source.bbox],source_hash:source.sourceHash,source_quote:boundedQuoteContext(source.sourceQuote,reference.source_quote),relation:reference.relation};
 });
 const grouped=new Map<string,typeof bound>();
 for(const source of bound){
  const key='block_id' in source?`${source.block_id}:${source.relation}:${source.source_hash}:${source.source_representation??"text"}`:JSON.stringify(source);
  const group=grouped.get(key)??[];group.push(source);grouped.set(key,group);
 }
 const merged=[...grouped.values()].flatMap(group=>{
  const first=group[0];if(group.length===1||!('block_id' in first))return group;
  const quotes=group.map(s=>normalizeQuoteWhitespace(s.source_quote));
  // Merge only inside one fragment actually sent to the model. Never bridge
  // unread gaps, drop an independent fact, or conceal a fabricated excerpt.
  const container=sources.filter(s=>s.blockId===first.block_id&&s.sourceHash===first.source_hash&&(s.sourceRepresentation??"text")===(first.source_representation??"text"))
   .find(s=>quotes.every(q=>q&&normalizeQuoteWhitespace(s.sourceQuote).includes(q)));
  if(!container)return group;
  const text=normalizeQuoteWhitespace(container.sourceQuote);
  const starts=quotes.map(q=>text.indexOf(q));
  const quote=exactSourceQuote(container.sourceQuote,text.slice(Math.min(...starts),Math.max(...starts.map((start,i)=>start+quotes[i].length))));
  if(!quote)return group;
  return [{...first,source_quote:quote}];
 });
 return {...draft,sources:merged};
}

/** Preserve context only inside the exact fragment sent to the model. A false
 * excerpt stays false; no different block, unread gap or database text is used. */
function boundedQuoteContext(text:string,quote:string):string {
 const exact=exactSourceQuote(text,quote);
 if(!exact)return quote;
 if(text.length<=2000)return text.trim();
 const start=text.indexOf(exact),end=start+exact.length;
 let left=0,right=text.length;
 for(const match of text.matchAll(/\n\s*\n/g)){
  const boundary=match.index!;
  if(boundary+match[0].length<=start)left=boundary+match[0].length;
  else if(boundary>=end){right=boundary;break;}
 }
 if(right-left<=2000)return text.slice(left,right).trim();
 // Oversized paragraphs keep whole sentences around the original match.
 const before=text.slice(left,start),after=text.slice(end,right);
 const prior=[...before.matchAll(/[。！？?!\n]/g)].at(-1);
 const next=after.search(/[。！？?!\n]/);
 const sentence=text.slice(prior?left+prior.index!+1:left,next<0?right:end+next+1).trim();
 return sentence.length<=2000?sentence:exact;
}

/** V2 identities are checked against authoritative task metadata, never inferred from model text. */
export const TASK_QUESTION_GENERATION_SCHEMA={...REFERENCED_QUESTION_GENERATION_SCHEMA,properties:{questions:{...REFERENCED_QUESTION_GENERATION_SCHEMA.properties.questions,maxItems:8,items:{...REFERENCED_QUESTION_GENERATION_SCHEMA.properties.questions.items,required:[...GROUNDED_QUESTION_DRAFT_JSON_SCHEMA.required,'source_chunk_id','generation_item_id'],properties:{...REFERENCED_QUESTION_GENERATION_SCHEMA.properties.questions.items.properties,source_chunk_id:{type:'string',pattern:'^[a-f0-9]{64}$'},generation_item_id:{type:'string',pattern:'^[a-f0-9]{64}$'}}}}}};
export function bindTaskDraft(draft:unknown,sources:GroundingSource[]):unknown {
 if(!record(draft))throw Error('invalid_generation_item');
 const item=sources.flatMap(s=>s.generationItems??[]).find(t=>t.id===draft.generation_item_id&&t.chunkId===draft.source_chunk_id);
 if(!item||!references(draft.sources))throw Error('invalid_generation_item');
 for(const ref of draft.sources){const source=sources[Number(ref.source_id.slice(1))-1];if(!source||source.chunkId!==item.chunkId||!source.generationItems?.some(t=>t.id===item.id))throw Error('source_outside_generation_item');}
 const {source_chunk_id,generation_item_id,...body}=draft;
 const bound=bindGeneratedSources(body,sources);
 if(!record(bound))throw Error('invalid_generation_item');
 if(item.focus){
  const answerQuotes=Array.isArray(bound.sources)?bound.sources.filter(s=>record(s)&&s.relation==='supports_answer'&&typeof s.source_quote==='string').map(s=>normalizeQuoteWhitespace((s as Record<string,unknown>).source_quote as string)):[];
  if(!item.focus.facts.every(fact=>answerQuotes.some(quote=>quote.includes(normalizeQuoteWhitespace(fact)))))throw Error('generation_focus_not_supported');
 }
 return {...bound,rubric:{...(record(bound.rubric)?bound.rubric:{}),source_chunk_id,generation_item_id,generation_angle:item.angle,generation_ordinal:item.ordinal}};
}

export function validTaskGeneration(value:unknown):boolean {
 if(!record(value)||Object.keys(value).length!==1||!Array.isArray(value.questions)||value.questions.length<1||value.questions.length>8)return false;
 return value.questions.every(question=>{
  if(!record(question)||typeof question.source_chunk_id!=='string'||!/^[a-f0-9]{64}$/.test(question.source_chunk_id)||typeof question.generation_item_id!=='string'||!/^[a-f0-9]{64}$/.test(question.generation_item_id))return false;
  const body=Object.fromEntries(Object.entries(question).filter(([key])=>!['source_chunk_id','generation_item_id'].includes(key)));
  return validateGroundedQuestionBody(body).ok&&references(body.sources);
 });
}
