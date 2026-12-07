import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createFlashcardDeckModule} from '../flashcards/deck-create-module';
import type {LearningActor} from './preparation';
type SourceQuestion={id:string;stem:string;options:Array<{id:string;text:string}>;answer:string[];explanation:string|null;converted?:boolean};
export function questionCardContent(q:Pick<SourceQuestion,'stem'|'options'|'answer'|'explanation'>){
 if(!q.answer.length||!q.stem.trim())throw Error('question_not_ready');
 const options=q.options.map(o=>`${o.id}. ${o.text}`).join('\n');
 return {front:`${q.stem}${options?`\n\n${options}`:''}`,back:`${q.answer.map(a=>q.options.find(o=>o.id===a)?.text??a).join('、')}${q.explanation?`\n\n${q.explanation}`:''}`};
}
export function createQuestionFlashcards(runtime:PostgresRuntime){
 async function list(actor:LearningActor){return runtime.withTenant(actor,async tx=>(await tx.query<SourceQuestion>(`SELECT v.id,v.stem,v.options,v.answer,v.explanation,EXISTS(SELECT 1 FROM question_flashcard_links l JOIN flashcard_versions fv ON fv.id=l.flashcard_version_id JOIN flashcards f ON f.id=fv.flashcard_id AND f.deleted_at IS NULL WHERE l.question_version_id=v.id) AS converted FROM questions q JOIN question_versions v ON v.id=q.current_version_id JOIN workspace_members m ON m.workspace_id=q.workspace_id AND m.learner_id=$2 AND m.role IN ('owner','editor') WHERE q.workspace_id=$1 AND q.status='ready' ORDER BY q.created_at,v.id`,[actor.workspaceId,actor.learnerId])).rows);}
 async function convert(actor:LearningActor,ids:string[]){
  if(!ids.length||ids.length>100||ids.some(id=>!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))throw Error('invalid_question_selection');
  const rows=await list(actor);const selected=[...new Set(ids)].map(id=>{const q=rows.find(q=>q.id===id);if(!q)throw Error('question_not_ready');return q;});
  const {deck}=await createFlashcardDeckModule(runtime).create(actor,{workspaceId:actor.workspaceId,title:'题目知识点',clientKey:`question-cards:${actor.workspaceId}`});
  const converted:string[]=[];
  for(const q of selected){const content=questionCardContent(q);const id=await runtime.withTenant(actor,async tx=>(await tx.query<{id:string}>('SELECT convert_question_flashcard_v1($1,$2,$3,$4,$5,$6) AS id',[q.id,uuidv7(),uuidv7(),deck.id,content.front,content.back])).rows[0]?.id);if(!id)throw Error('card_conversion_failed');converted.push(id);}
  return {count:new Set(converted).size,deckId:deck.id,href:`/reviews/${actor.workspaceId}?queue=new`};
 }
 return {list,convert};
}
