import type {PostgresRuntime} from '@/db/postgres/runtime';
import {currentUsageWork, prepareTextOutput} from '@/features/energy/server';
import {billUsageEvents} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import type {CourseActor} from './store';
import {durableTeacherCall} from './durable-teacher-call';
import {queueLiveQuestions} from './live-question-store';
import {
  hasUsablePartialClassroomAnalysis, liveClassroomAnalysisRequest, parseLiveQuestions, type LiveQuestionInput,
} from './live-question-model';
import {parseLiveTopics,type TranscriptTopic} from './live-topic-model';
import {advanceTranscriptTopics} from './transcript-topic-model';
import {checkedTranscriptTopics,readTranscriptTopicState,saveTranscriptTopicState,topicSourcesCurrent} from './transcript-topic-store';


export async function processLiveQuestions(
  runtime: PostgresRuntime, actor: CourseActor,
  work: {id: string; session_id: string; input: Partial<LiveQuestionInput>; lease_token: string},
  live: () => Promise<unknown>, signal: AbortSignal,
) {
  if(work.input.mode==='topic-regroup'){
    await (await import('./transcript-topic-worker')).processTopicRegroup(runtime,actor,work,live,signal);
    await queueLiveQuestions(runtime,actor,work.session_id);
    return;
  }
  const {spans,topicInput} = work.input;
  if (!spans?.length) throw Error('sources_not_ready');
  const budget = await prepareTextOutput([...spans,...(topicInput?.spans??[])].map(span => span.text), 4000);
  const model = createMiniMaxTeacher(process.env, undefined, {
    feature: 'course.notes', maxOutputTokens: budget?.maxOutputTokens ?? 1024,
    maxReplyChars: budget?.maxReplyChars ?? 4000, timeoutMs: 60000,
  });
  const analysisInput={...work.input,spans,throughMs:work.input.throughMs??spans.at(-1)!.endMs,throughSequence:work.input.throughSequence??spans.at(-1)!.sequence};
  const request=liveClassroomAnalysisRequest(analysisInput);
  const response = await durableTeacherCall(runtime, actor, 'course_work_items', work.id, work.lease_token,
    'liveQuestionsResponse', () => {
      if (!model) throw Error('teacher_unavailable');
      return model.answer(
        request.system, request.messages, signal, request.schema, value=>hasUsablePartialClassroomAnalysis(value,analysisInput),
      );
    });
  let output: {questions?:unknown;topics?:unknown;topicSummary?:unknown;pendingDecision?:unknown} = {};
  try {output = JSON.parse(response.reply);} catch {console.warn(JSON.stringify({event:'classroom_analysis_invalid',workId:work.id,part:'json'}));}
  let items: ReturnType<typeof parseLiveQuestions> = [];
  let topics: TranscriptTopic[]|undefined;
  try {items = work.input.includeQuestions===false?[]:parseLiveQuestions(output,spans,work.id);}
  catch {console.warn(JSON.stringify({event:'classroom_analysis_invalid',workId:work.id,part:'questions'}));}
  if(topicInput&&!topicInput.policy&&output?.topics!==undefined){
    try {topics=parseLiveTopics(output.topics,topicInput,work.id);}
    catch {console.warn(JSON.stringify({event:'classroom_analysis_invalid',workId:work.id,part:'topics'}));}
  }
  await live();
  await runtime.withTenant(actor, async tx => {
    const usage = currentUsageWork();
    if (usage) await tx.query('SELECT energy_usage_balance_v2($1)', [usage.requestId]);
    const state=topicInput?.policy?await readTranscriptTopicState(tx,actor,work.session_id,true):undefined;
    const locked = await tx.query(`SELECT id FROM course_work_items
      WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE`, [work.id, work.lease_token]);
    if (!locked.rows.length) throw Error('job_cancelled');
    let newTitles:string[]=[];
    if(state&&topicInput&&await topicSourcesCurrent(tx,actor,work.session_id,topicInput.spans)){
      if(state.pending&&(await checkedTranscriptTopics(tx,actor,work.session_id,[state.pending]))[0].title!==state.pending.title)state.pending=undefined;
      let next=state;
      try{next=advanceTranscriptTopics(state,topicInput,output,work.id,work.input.flush);}
      catch{console.warn(JSON.stringify({event:'classroom_analysis_invalid',workId:work.id,part:'topics'}));}
      if(next!==state){
        const existing=new Set(state.topics.map(topic=>topic.id));
        newTitles=next.topics.filter(topic=>!existing.has(topic.id)).map(topic=>topic.title);
        await saveTranscriptTopicState(tx,work.session_id,next);topics=next.topics;
      }
    }
    const delivered=[...items.map(item=>item.question),...newTitles,...(!state?(topics??[]).filter(topic=>topic.id.startsWith(work.id+':')).map(topic=>topic.title):[])];
    if (usage && delivered.length) await billUsageEvents(usage, tx, [{
      id: `live-questions:${work.id}`, dimension: 'outputChars',
      quantity: visibleCharacters(delivered.join('\n')),
    }]);
    await tx.query(`UPDATE course_work_items SET state='complete',
      checkpoint=coalesce(checkpoint,'{}'::jsonb)||$3::jsonb
      WHERE id=$1 AND lease_token=$2`, [work.id, work.lease_token, JSON.stringify({questionSuggestions:items,...(topics?{transcriptTopics:topics}:{})})]);
    await tx.query('UPDATE course_sessions SET revision=revision+1 WHERE id=$1', [work.session_id]);
  });
  await queueLiveQuestions(runtime, actor, work.session_id,work.input.flush);
}
