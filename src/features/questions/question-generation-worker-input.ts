import {createHash} from 'node:crypto';
import type {SourceObjectReader} from '../security/file-scan-handler';
import {readOcrObject} from '../documents/enhanced-ocr/object';
import {IMAGE_EVIDENCE_LABEL,imageEvidenceKey} from '../documents/image-evidence';
import type {HistoricalQuestion} from './semantic-duplicates';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import { v7 as uuidv7 } from "uuid";
import type { PostgresRuntime } from "@/db/postgres/runtime";
import type { GroundingSource } from "./grounding-source-module";
import {isScopedQuestionTypes,type ScopedQuestionTypes} from './generation-question-types';

export type QuestionGenerationWorkerInput = { jobId:string; workspaceId:string; learnerId:string; documentVersionId:string; maxSourceCharacters:number; requestedCount:number; difficulty?:GenerationDifficulty; sources:GroundingSource[]; excludedQuestions?:string[];excludedQuestionDetails?:HistoricalQuestion[];questionTypes?:ScopedQuestionTypes };
export function createQuestionGenerationWorkerInputModule(runtime:PostgresRuntime,reader?:SourceObjectReader){return {async load(jobId:string):Promise<QuestionGenerationWorkerInput>{
 if(!uuidV7(jobId))throw new Error("invalid_question_generation_job");
 const loaded=await runtime.withTenant({learnerId:uuidv7()},async({query})=>{
  const result=await query<{result:unknown}>("SELECT load_question_generation_input_v1($1) AS result",[jobId]);const row=result.rows[0]?.result;if(!record(row))throw new Error("question_generation_input_missing");
  const input=parse(row),tasks=input.sources.flatMap(s=>s.generationItems??[]);
  if(!tasks.some(t=>t.questionTypes!==undefined))return input;
  if(!tasks.every(t=>isScopedQuestionTypes(t.questionTypes)&&JSON.stringify(t.questionTypes)===JSON.stringify(tasks[0].questionTypes)))throw Error('invalid_generation_question_types');
  return {...input,questionTypes:tasks[0].questionTypes};
 });
 for(const source of loaded.sources){
  if(!source.visualEvidence)continue;
  if(!reader)throw Error('image_source_reader_missing');
  const bytes=await readOcrObject(reader,source.visualEvidence.objectKey,AbortSignal.timeout(30000));
  if(bytes.length>7*1024*1024||createHash('sha256').update(bytes).digest('hex')!==source.visualEvidence.sha256)throw Error('image_source_changed');
  source.imageData=bytes.toString('base64');
 }
 return loaded;
 }};}
function parse(row:Record<string,unknown>):QuestionGenerationWorkerInput{if((row.difficulty!==undefined&&!isGenerationDifficulty(row.difficulty))||!uuidV7(row.jobId)||!uuidV7(row.workspaceId)||!uuidV7(row.learnerId)||!uuidV7(row.documentVersionId)||!Number.isSafeInteger(row.maxSourceCharacters)||!Number.isSafeInteger(row.requestedCount)||!Array.isArray(row.sources))throw new Error("invalid_question_generation_input");return {jobId:row.jobId,workspaceId:row.workspaceId,learnerId:row.learnerId,documentVersionId:row.documentVersionId,maxSourceCharacters:row.maxSourceCharacters as number,requestedCount:row.requestedCount as number,...(row.difficulty===undefined?{}:{difficulty:row.difficulty as GenerationDifficulty}),sources:row.sources.map(source),...(Array.isArray(row.excludedQuestions)&&row.excludedQuestions.length?{excludedQuestions:row.excludedQuestions.filter((stem):stem is string=>typeof stem==="string").slice(0,100)}:{}),...(Array.isArray(row.excludedQuestionDetails)&&row.excludedQuestionDetails.length?{excludedQuestionDetails:row.excludedQuestionDetails.filter((q:unknown):q is HistoricalQuestion=>record(q)&&typeof q.stem==='string'&&typeof q.type==='string'&&(q.options===undefined||Array.isArray(q.options))&&(q.answer===undefined||Array.isArray(q.answer))).slice(0,100)}:{})}}
function source(value:unknown):GroundingSource{if(!record(value)||!uuidV7(value.documentVersionId)||!uuidV7(value.pageId)||!uuidV7(value.blockId)||!Array.isArray(value.bbox)||value.bbox.length!==4||!value.bbox.every(x=>typeof x==="number")||typeof value.sourceQuote!=="string"||typeof value.sourceHash!=="string"||(value.sourceRepresentation!==undefined&&!(["text","markdown"] as unknown[]).includes(value.sourceRepresentation)))throw new Error("invalid_question_generation_source");return {...visualSource(value),...(Array.isArray(value.uncertainTerms)?{uncertainTerms:value.uncertainTerms.filter((t:unknown):t is string=>typeof t==='string'&&t.length>0&&t.length<=32)}:{}),...(value.sourceRepresentation==="text"||value.sourceRepresentation==="markdown"?{sourceRepresentation:value.sourceRepresentation}:{}),...(typeof value.chunkId==='string'?{chunkId:value.chunkId}:{}),...(Array.isArray(value.generationItems)?{generationItems:value.generationItems as NonNullable<GroundingSource['generationItems']>} :{}),documentVersionId:value.documentVersionId,pageId:value.pageId,blockId:value.blockId,bbox:value.bbox as [number,number,number,number],sourceQuote:value.sourceQuote,sourceHash:value.sourceHash}}
function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v)} function uuidV7(v:unknown):v is string{return typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)}

function visualSource(value:Record<string,unknown>){
 if(value.visualEvidence===undefined)return {};
 const v=value.visualEvidence;
 if(!record(v)||typeof v.objectKey!=='string'||typeof v.sha256!=='string'||!imageEvidenceKey(v.objectKey,String(value.documentVersionId))||v.sha256!==v.objectKey.split('/').at(-1)?.slice(0,64)||v.pageNumber!==1||value.sourceQuote!==IMAGE_EVIDENCE_LABEL)throw Error('invalid_image_generation_source');
 return {visualEvidence:{objectKey:v.objectKey,sha256:v.sha256,pageNumber:1}};
}
