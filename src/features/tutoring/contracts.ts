import Ajv from 'ajv';
export const TUTOR_MODES=['hint','explain','clarify','example','drill','check'] as const;
export type TutorMode=typeof TUTOR_MODES[number];
import {HINTS} from './hints';
export {HINTS} from './hints';
export type TutorSource={documentVersionId:string;pageId:string;blockId:string;pageNumber:number;sourceQuote:string;sourceHash:string;bbox:number[]};
export type TutorStep={id:string;title:string;body:string;sourceIndices:number[]};
export type TutorLesson={kind:'lesson';doubt?:string;summary:string;steps:TutorStep[];possibleCauses:{code:string;message:string}[]};
export type TutorDrill={kind:'drill';stem:string;options:{id:string;text:string}[];answer:string[];explanation:string;sourceIndices:number[]};
export type TutorHint={kind:'hint';strategy:keyof typeof HINTS;text:string;levels?:string[];fallback?:boolean};
export type TutorOutput=TutorLesson|TutorDrill|TutorHint;
const text=(max:number)=>({type:'string',minLength:1,maxLength:max});
const indices={type:'array',minItems:1,maxItems:5,uniqueItems:true,items:{type:'integer',minimum:0}};
const object=(properties:Record<string,unknown>)=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
export const HINT_SCHEMA=object({strategy:{type:'string',enum:Object.keys(HINTS)}});
export const LESSON_SCHEMA=object({summary:text(600),steps:{type:'array',minItems:1,maxItems:4,items:object({id:{type:'string',pattern:'^s[1-4]$'},title:text(80),body:text(1600),sourceIndices:indices})},possibleCauses:{type:'array',maxItems:2,items:object({code:{type:'string',enum:['concept','condition','calculation','memory','method']}})}});
export const FOCUSED_SCHEMA={...LESSON_SCHEMA,properties:{...LESSON_SCHEMA.properties,steps:{...LESSON_SCHEMA.properties.steps as object,maxItems:1},possibleCauses:{type:'array',maxItems:0,items:{type:'object'}}}};
export const DRILL_SCHEMA=object({stem:text(2000),options:{type:'array',minItems:2,maxItems:4,items:object({id:{type:'string',enum:['A','B','C','D']},text:text(500)})},answer:{type:'array',minItems:1,maxItems:1,items:{type:'string',enum:['A','B','C','D']}},explanation:text(2000),sourceIndices:indices});
const ajv=new Ajv({allErrors:false});const validators={hint:ajv.compile(HINT_SCHEMA),lesson:ajv.compile(LESSON_SCHEMA),focused:ajv.compile(FOCUSED_SCHEMA),drill:ajv.compile(DRILL_SCHEMA)};
// Bank lessons have no document references; preserve every other schema constraint.
export function withoutSourceReferences<T>(schema:T):T{
 const result=structuredClone(schema);
 const walk=(value:unknown)=>{if(!value||typeof value!=='object')return;for(const [key,child] of Object.entries(value)){if(key==='sourceIndices'&&child&&typeof child==='object')Object.assign(child,{minItems:0,maxItems:0});else walk(child);}};
 walk(result);return result;
}
const ungroundedValidators={hint:validators.hint,lesson:ajv.compile(withoutSourceReferences(LESSON_SCHEMA)),focused:ajv.compile(withoutSourceReferences(FOCUSED_SCHEMA)),drill:ajv.compile(withoutSourceReferences(DRILL_SCHEMA))};
export function validateTutorOutput(value:unknown,mode:string,sourceCount:number,ungrounded=false):TutorOutput{
 const kind=mode==='hint'?'hint':['drill','check'].includes(mode)?'drill':'lesson';
 const name=['clarify','example'].includes(mode)?'focused':kind;
 const validator=ungrounded?ungroundedValidators[name as keyof typeof validators]:validators[name as keyof typeof validators];
 if(!validator(value))throw new Error('tutor_output_invalid');
 if(kind==='hint'){
  const strategy=(value as {strategy:keyof typeof HINTS}).strategy;return {kind,strategy,text:HINTS[strategy][0]};
 }
 const content=value as Omit<TutorLesson,'kind'>|Omit<TutorDrill,'kind'>;
 const refs=kind==='lesson'?(content as TutorLesson).steps.flatMap(step=>step.sourceIndices):(content as TutorDrill).sourceIndices;
 if((!ungrounded&&!refs.length)||refs.some(index=>index>=sourceCount))throw new Error('tutor_source_invalid');
 if(kind==='lesson'){
  const lesson=content as TutorLesson;
  if(new Set(lesson.steps.map(step=>step.id)).size!==lesson.steps.length)throw new Error('tutor_output_invalid');
  if(new Set(lesson.possibleCauses.map(c=>c.code)).size!==lesson.possibleCauses.length)throw new Error('tutor_diagnosis_invalid');
  const causes:Record<string,string>={concept:'可能对题目中的概念区分还不太确定，是这样吗？',condition:'可能漏看了题目中的某个条件或限定词，是这样吗？',calculation:'可能在关系式、单位或计算步骤上卡住了，是这样吗？',memory:'可能一时没有想起资料里的关键对应关系，是这样吗？',method:'可能还不确定该先找条件，还是先比较选项，是这样吗？'};
  return {...lesson,possibleCauses:lesson.possibleCauses.map(c=>({code:c.code,message:causes[c.code]})),kind};
 }
 const drill=content as TutorDrill;
 if(new Set(drill.options.map(option=>option.id)).size!==drill.options.length||!drill.options.some(option=>option.id===drill.answer[0]))throw new Error('tutor_output_invalid');
 return {...drill,kind};
}
export function publicTutorOutput(value:unknown,answered=false):unknown{
 if(value&&typeof value==='object'&&'kind' in value&&value.kind==='drill'&&!answered){
  const drill=value as TutorDrill;return {kind:drill.kind,stem:drill.stem,options:drill.options};
 }
 return value;
}

export const TUTOR_REVIEW_SCHEMA=object({supported:{type:'boolean'},focused:{type:'boolean'}});
export function validTutorReview(value:unknown):value is {supported:boolean;focused:boolean}{return !!value&&typeof value==='object'&&Object.keys(value).length===2&&'supported' in value&&typeof value.supported==='boolean'&&'focused' in value&&typeof value.focused==='boolean';}

/** Ignore only the model protocol wrapper; keep substantive answer doubts intact. */
export function normalizeAnswerDoubt(value:string|undefined):string{
 return (value??'').replace(/<\/?doubt\s*>/gi,'').trim();
}
