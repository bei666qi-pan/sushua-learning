import type {PostgresRuntime, TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {LIVE_QUESTION_INTERVAL, LIVE_QUESTION_MIN_CHARACTERS, type LiveQuestionInput, type QuestionSpan, type QuestionSuggestions} from './live-question-model';
import type {TopicSpan, TranscriptTopic} from './live-topic-model';
import {classroomTranscriptText} from '@/features/audio/asr-text';
import {checkedTranscriptTopics,readTranscriptTopicState,readTopicSpans,topicFingerprint} from './transcript-topic-store';

export async function queueLiveQuestions(runtime: PostgresRuntime, actor: CourseActor, sessionId: string, flush = false) {
  await runtime.withTenant(actor, async tx => {
    const session = await tx.query<{state: string}>(`SELECT s.state FROM course_sessions s
      JOIN classroom_records r ON r.id=s.id
      JOIN workspaces w ON w.id=s.workspace_id AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL
      WHERE s.id=$1 AND s.workspace_id=$2 AND s.learner_id=$3 AND s.state<>'cancelled'
      FOR UPDATE OF s`, [sessionId, actor.workspaceId, actor.learnerId]);
    if (!session.rows.length) return;
    flush ||= session.rows[0].state !== 'active';
    if((await tx.query("SELECT id FROM course_work_items WHERE session_id=$1 AND kind='live_questions' AND state IN('queued','running') LIMIT 1",[sessionId])).rows.length)return;
    const topicState=await readTranscriptTopicState(tx,actor,sessionId);
    if(!topicState)return;
    if(topicState.regroupWorkId&&!(await tx.query('SELECT id FROM course_work_items WHERE id=$1',[topicState.regroupWorkId])).rows.length){
      const spans=await readTopicSpans(tx,actor,sessionId),throughMs=spans.at(-1)?.endMs??0;
      if(!spans.length)return;
      const input:LiveQuestionInput={mode:'topic-regroup',topicProtocol:1,throughMs,throughSequence:0,spans:[],includeQuestions:false,
        regroupFingerprint:topicFingerprint(spans),topicInput:{afterMs:0,throughMs,spans:[],topics:[],policy:topicState.policy,revision:topicState.revision}};
      await tx.query(`INSERT INTO course_work_items(id,workspace_id,learner_id,session_id,kind,item_key,input) VALUES($1,$2,$3,$4,'live_questions',$5,$6)`,
        [topicState.regroupWorkId,actor.workspaceId,actor.learnerId,sessionId,'topic-regroup:'+topicState.regroupWorkId,JSON.stringify(input)]);
      await tx.query('UPDATE course_sessions SET revision=revision+1 WHERE id=$1',[sessionId]);
      return;
    }
    const latest = (await tx.query<{state: string; input: LiveQuestionInput}>(`SELECT state,input FROM course_work_items
      WHERE session_id=$1 AND kind='live_questions' AND input->>'mode' IS DISTINCT FROM 'topic-regroup' ORDER BY created_at DESC,id DESC LIMIT 1`, [sessionId])).rows[0];
    if (latest && ['queued', 'running'].includes(latest.state)) return;
    const after = latest?.input.throughMs ?? 0;
    const bounds = (await tx.query<{startMs: number; throughMs: number; characters: number}>(`SELECT
      min(start_ms)::int AS "startMs", max(end_ms)::int AS "throughMs",
      coalesce(sum(length(text_content)) FILTER(WHERE end_ms>$2),0)::int AS characters
      FROM course_session_slices WHERE session_id=$1 AND live_recorded AND state='ready' AND text_content<>''`,
    [sessionId, after])).rows[0];
    if (!bounds?.throughMs) return;
    let includeQuestions = bounds.throughMs - (latest ? after : bounds.startMs) >= LIVE_QUESTION_INTERVAL &&
      bounds.characters >= LIVE_QUESTION_MIN_CHARACTERS;
    // The attempted frontier also includes failed/unknown calls, so a new work item
    // cannot silently replay the same paid analysis window.
    const attempted = (await tx.query<{throughMs: number}>(`SELECT (input->'topicInput'->>'throughMs')::int AS "throughMs"
      FROM course_work_items WHERE session_id=$1 AND kind='live_questions' AND input->'topicInput' IS NOT NULL AND input->>'mode' IS DISTINCT FROM 'topic-regroup'
      ORDER BY created_at DESC,id DESC LIMIT 1`, [sessionId])).rows[0];
    const topicAfter = Math.max(attempted?.throughMs??0,topicState.analyzedThroughMs??0);
    const finalTopicCheck=flush&&!!topicState.pending&&latest?.state==='complete'&&!latest.input.flush;
    const topicSpans = (await tx.query<TopicSpan>(`WITH pending AS (
      SELECT min(start_ms) AS start_ms FROM course_session_slices WHERE session_id=$1 AND live_recorded AND state='queued'
    ), tail AS (
      SELECT start_ms,end_ms,text_content,sha256,
        sum(length(text_content)) OVER(ORDER BY start_ms,end_ms) AS characters,
        row_number() OVER(ORDER BY start_ms,end_ms) AS position
      FROM course_session_slices WHERE session_id=$1 AND live_recorded AND state='ready' AND text_content<>''
        AND end_ms>$2 AND end_ms<=coalesce((SELECT start_ms FROM pending),2147483647)
    ) SELECT start_ms AS "startMs",end_ms AS "endMs",text_content AS text,sha256 AS "sourceFingerprint"
      FROM tail WHERE characters<=4000 OR position=1 ORDER BY start_ms,end_ms LIMIT 200`, [sessionId, topicAfter])).rows
      .map(span => ({...span, text: classroomTranscriptText(span.text)})).filter(span => span.text);
    const topicThrough = topicSpans.at(-1)?.endMs ?? topicAfter;
    const topicReady = finalTopicCheck||topicSpans.length > 0 && (flush ||
      topicThrough - (topicAfter || topicSpans[0].startMs) >= LIVE_QUESTION_INTERVAL &&
      topicSpans.reduce((count, span) => count + span.text.length, 0) >= LIVE_QUESTION_MIN_CHARACTERS);
    if (!includeQuestions && !topicReady) return;
    const spans = (await tx.query<QuestionSpan>(`WITH recent AS (
      SELECT sequence,start_ms,end_ms,text_content,
        sum(length(text_content)) OVER(ORDER BY start_ms DESC,sequence DESC) AS characters
      FROM course_session_slices WHERE session_id=$1 AND live_recorded AND state='ready'
        AND text_content<>'' AND end_ms>$2-120000 AND end_ms<=$2
    ) SELECT sequence,start_ms AS "startMs",end_ms AS "endMs",text_content AS text
      FROM recent WHERE characters<=4000 ORDER BY start_ms,sequence`, [sessionId, bounds.throughMs])).rows
      .map(span => ({...span, text: classroomTranscriptText(span.text)})).filter(span => span.text);
    if (!spans.length) return;
    includeQuestions &&= spans.filter(span => span.endMs > after)
      .reduce((count, span) => count + span.text.length, 0) >= LIVE_QUESTION_MIN_CHARACTERS;
    if (!includeQuestions && !topicReady) return;
    const input: LiveQuestionInput = {topicProtocol:1,throughMs: bounds.throughMs, throughSequence: spans.at(-1)!.sequence, spans, includeQuestions, flush};
    if (topicReady) {
      const topics = await readTranscriptTopics(tx, actor, sessionId);
      const overlap = (await tx.query<TopicSpan>(`SELECT start_ms AS "startMs",end_ms AS "endMs",text_content AS text,sha256 AS "sourceFingerprint"
        FROM course_session_slices WHERE session_id=$1 AND live_recorded AND state='ready' AND text_content<>''
        AND end_ms<=$2 AND end_ms>$2-30000 ORDER BY start_ms DESC LIMIT 6`, [sessionId, topicAfter])).rows.reverse()
        .map(span => ({...span, text: classroomTranscriptText(span.text)})).filter(span => span.text);
      input.topicInput = {afterMs: topicAfter, throughMs: topicThrough, topics, spans: [...overlap, ...topicSpans],policy:topicState.policy,revision:topicState.revision,summary:topicState.summary,pending:topicState.pending};
    }
    await tx.query(`INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,input)
      VALUES($1,$2,$3,'live_questions',$4,$5) ON CONFLICT DO NOTHING`,
    [actor.workspaceId, actor.learnerId, sessionId, `questions:${input.throughSequence}:topics:${input.topicInput?.throughMs ?? topicAfter}${finalTopicCheck?':flush':''}`, JSON.stringify(input)]);
    await tx.query('UPDATE course_sessions SET revision=revision+1 WHERE id=$1', [sessionId]);
  });
}

export async function readTranscriptTopics(tx: TenantTransaction, actor: CourseActor, sessionId: string): Promise<TranscriptTopic[]> {
  const state=await readTranscriptTopicState(tx,actor,sessionId);
  return state?checkedTranscriptTopics(tx,actor,sessionId,state.topics):[];
}

export async function readQuestionSuggestions(tx: TenantTransaction, actor: CourseActor, sessionId: string): Promise<QuestionSuggestions> {
  const value = (await tx.query<QuestionSuggestions>(`SELECT
    coalesce((SELECT checkpoint->'questionSuggestions' FROM course_work_items
      WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='live_questions' AND state='complete'
        AND jsonb_typeof(checkpoint->'questionSuggestions')='array'
        AND jsonb_array_length(checkpoint->'questionSuggestions')>0
      ORDER BY created_at DESC,id DESC LIMIT 1),'[]'::jsonb) AS items,
    EXISTS(SELECT 1 FROM course_work_items WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3
      AND kind='live_questions' AND input->>'mode' IS DISTINCT FROM 'topic-regroup' AND state IN ('queued','running')) AS pending`,
  [sessionId, actor.workspaceId, actor.learnerId])).rows[0];
  return value ?? {items: [], pending: false};
}
