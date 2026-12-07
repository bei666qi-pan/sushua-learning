'use client';

import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from 'react';
import {ArrowUp, MessageCircle} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {useUiText} from '@/i18n/text';
import {courseRequest} from './client';
import {ClassroomLiveNotes} from './classroom-live-notes';
import {type ClassroomTranscriptLine} from './classroom-live-text';
import {ClassroomSelectionActions} from './classroom-selection-actions';
import type {ClassroomSelection} from './classroom-selection';
import {LearningAssistant} from './learning-assistant';
import type {AssistantStartRequest, LearningAssistantScope} from './assistant-events';
import type {LiveNote} from './live-notes';
import type {QuestionSuggestions, SuggestedClassroomQuestion} from './live-question-model';
import {useTranscriptPreviews} from './transcript-preview-view';
import type {TranscriptTopic} from './live-topic-model';
import type {TranscriptTopicView} from './transcript-topic-model';
import {ManagedClassroomTranscript} from './transcript-topic-controls';
import {useSourceOrganization} from './use-source-organization';
import type {TranscriptOrganizationView} from './transcript-organization-contract';
import {learningIssueMessage} from '@/features/ai/learning-issue';
const isOrganizing=(value:TranscriptOrganizationView)=>value.running;

type LiveClassroomView = {
  transcript: ClassroomTranscriptLine[];
  transcriptNextCursor?: number;
  transcriptCount?: number;
  transcriptTopics?: TranscriptTopic[];
  transcriptTopicState?:TranscriptTopicView;
  questionSuggestions?: QuestionSuggestions;
  assistantBusy?: boolean;
};

export const ClassroomStudy = React.memo(function ClassroomStudy({workspaceId, sessionId, learnerId, enabled, paused, lines}: {
  workspaceId: string; sessionId: string; learnerId: string;
  enabled: boolean; paused: boolean; lines: LiveNote[];
}) {
  const uiText = useUiText();
  const organization=useSourceOrganization<TranscriptOrganizationView>({courseId:workspaceId,learnerId,resource:`sessions/${sessionId}/transcript-organization`,isRunning:isOrganizing});
  const previews = useTranscriptPreviews(workspaceId, sessionId);
  const [text, setText] = useState<ClassroomTranscriptLine[]>([]);
  const [topics,setTopics] = useState<TranscriptTopic[]>([]);
  const [topicState,setTopicState]=useState<TranscriptTopicView>();
  const [suggestions, setSuggestions] = useState<QuestionSuggestions>({items: [], pending: false});
  const [visibleQuestions, setVisibleQuestions] = useState<SuggestedClassroomQuestion[]>([]);
  const [focused, setFocused] = useState(false), [selecting, setSelecting] = useState(false);
  const [question, setQuestion] = useState(''), [open, setOpen] = useState(false), [working, setWorking] = useState(false), [loaded, setLoaded] = useState(false);
  const [intent, setIntent] = useState<{scope: LearningAssistantScope; startRequest?: AssistantStartRequest}>();
  const known = useRef<ClassroomTranscriptLine[]>([]), busy = useRef(false), dirty = useRef(true);
  const latest = useRef({enabled, lines, suggestions, hasAssistant: !!intent, working});
  const intents = useRef(new Map<string, string>()), reveal = useRef(false);
  const assistantPanel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null), toggle = useRef<HTMLButtonElement>(null), panelId = useId();
  const storageKey = `sushua.assistant-draft.v1:${learnerId}:${workspaceId}:classroom:${sessionId}`;
  if (latest.current.enabled !== enabled || latest.current.lines !== lines) dirty.current = true;
  latest.current = {enabled, lines, suggestions, hasAssistant: !!intent, working};

  useEffect(() => {
    try {setQuestion(sessionStorage.getItem(storageKey) ?? '');} catch {/* The current input remains usable. */}
  }, [storageKey]);
  useEffect(() => {
    if (!open || !reveal.current) return;
    reveal.current = false;
    assistantPanel.current?.scrollIntoView?.({block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
  }, [open, intent]);
  useEffect(() => {
    if (!focused && !selecting) setVisibleQuestions(suggestions.items);
  }, [suggestions.items, focused, selecting]);
  useEffect(() => {
    known.current = []; setText([]); setTopics([]);setTopicState(undefined);
    const controller = new AbortController();
    const refresh = async () => {
      if (document.hidden || busy.current) return;
      busy.current = true;
      const requestedLines = latest.current.lines;
      try {
        let cursor = known.current.find(line => line.state !== 'ready')?.sequence ?? known.current.at(-1)?.sequence ?? 0;
        do {
          const value = await courseRequest<LiveClassroomView>(workspaceId,
            `sessions/${sessionId}?transcriptCursor=${cursor}`, undefined, undefined, learnerId, controller.signal);
          if (controller.signal.aborted) return;
          const prior=new Map(known.current.map(line=>[line.sequence,line]));
          if (value.transcript.some(line=>prior.has(line.sequence)&&prior.get(line.sequence)!.startMs!==line.startMs)||
              value.transcriptCount!==undefined&&value.transcriptCount<known.current.length) {
            known.current=[];cursor=0;continue;
          }
          known.current = [...new Map([...known.current, ...value.transcript].map(line => [line.sequence, line])).values()]
            .sort((left, right) => left.sequence - right.sequence);
          setText(known.current);
          if (value.transcriptTopics) setTopics(value.transcriptTopics);
          if(value.transcriptTopicState)setTopicState(value.transcriptTopicState);
          setLoaded(true);
          if (!latest.current.hasAssistant) setWorking(value.assistantBusy ?? false);
          if (value.questionSuggestions) setSuggestions(value.questionSuggestions);
          if (value.transcriptNextCursor === undefined) break;
          cursor = value.transcriptNextCursor;
        } while (!controller.signal.aborted);
        dirty.current = latest.current.lines !== requestedLines;
      } catch {/* Recording status reports connection failures. Confirmed text stays readable. */}
      finally {busy.current = false;}
    };
    void refresh();
    const timer = setInterval(() => {
      if (latest.current.enabled || dirty.current || latest.current.suggestions.pending || latest.current.working ||
          latest.current.lines.some(line => line.status === 'pending') || known.current.some(line => line.state === 'queued')) void refresh();
    }, 2500);
    return () => {controller.abort(); clearInterval(timer);};
  }, [workspaceId, sessionId, learnerId]);


  const draft = useCallback((value: string) => {
    setQuestion(value);
    try {if (value) sessionStorage.setItem(storageKey, value); else sessionStorage.removeItem(storageKey);} catch {/* Preserve the input in memory. */}
  }, [storageKey]);
  const composer = useMemo(() => ({value: question, onChange: draft, inputRef: input}), [question, draft]);
  function ask(value?: string, selection?: ClassroomSelection, suggestion?: SuggestedClassroomQuestion) {
    if ((working || !loaded) && value) return;
    if (!value && intent) {setOpen(true); return;}
    const context = !selection && !suggestion && open && intent ? intent.scope.context : {
      kind: 'classroom' as const, classroomId: sessionId,
      ...(selection ? {selection} : {}), ...(suggestion ? {atMs: suggestion.atMs} : {}),
    };
    let startRequest: AssistantStartRequest | undefined;
    if (value) {
      const identity = selection ? JSON.stringify(selection) : suggestion?.id;
      let id = identity ? intents.current.get(identity) : undefined;
      if (!id) {id = crypto.randomUUID(); if (identity) intents.current.set(identity, id);}
      startRequest = {id, learnerId, question: value};
    }
    reveal.current = !!selection || !!suggestion;
    setIntent({scope: {workspaceId, context, label: uiText('本节课堂')}, startRequest});
    setOpen(true);
  }
  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value) toggle.current?.focus({preventScroll: true});
  }
  const displayedLines = useMemo(() => {
    const displayed = new Map(text.map(line => [line.sequence, line]));
    for (const preview of previews) if (displayed.get(preview.sequence)?.state !== 'ready') displayed.set(preview.sequence, {...preview, state: 'streaming'});
    return [...displayed.values()].sort((left, right) => left.sequence - right.sequence);
  }, [text, previews]);
  const failed = lines.some(line => line.status === 'failed') || text.some(line => line.state === 'failed');
  return <section className="classroom-study" aria-label={uiText('课堂提问与记录')}>
    <div className="classroom-quick-ask" onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => {if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);}}>
        <form onSubmit={event => {event.preventDefault(); if (question.trim()) ask(question.trim());}}>
          <Button ref={toggle} type="button" size="icon" variant="ghost" className="classroom-open-chat" aria-label={uiText('继续对话')}
            aria-expanded={open} aria-controls={panelId} onClick={() => open ? assistantPanel.current?.focus({preventScroll: true}) : ask()}><MessageCircle/></Button>
          <Textarea ref={input} rows={1} value={question} maxLength={2000} aria-label={uiText('问问这节课')}
            placeholder={uiText('哪里没听懂？问问这节课…')} onChange={event => draft(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Escape' && open) {event.preventDefault(); changeOpen(false);}
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault(); if (question.trim()) ask(question.trim());
              }
            }}/>
          <Button type="submit" size="icon" disabled={!loaded || working || !question.trim()} aria-label={uiText('发送问题')}><ArrowUp/></Button>
        </form>
      {!!visibleQuestions.length && <div className="classroom-question-suggestions" aria-label={uiText('推荐问题')}>
        {visibleQuestions.map(item => <Button key={item.id} variant="ghost" disabled={!loaded || working}
          onClick={() => ask(item.question, undefined, item)}>{item.question}</Button>)}
      </div>}
    </div>
    {intent && <LearningAssistant id={panelId} presentation="inline" composer={composer} open={open} onOpenChange={changeOpen}
      scope={intent.scope} learnerId={learnerId} startRequest={intent.startRequest} panelRef={assistantPanel} onWorkingChange={setWorking}/>}
    <ClassroomSelectionActions disabled={!loaded || working} onSelectionChange={setSelecting}
      onExplain={selection => ask(uiText('请结合这节课的上下文，解释所选内容。'), selection)}>
      <ClassroomLiveNotes workspaceId={workspaceId} sessionId={sessionId} transcript={
        <ManagedClassroomTranscript workspaceId={workspaceId} sessionId={sessionId} learnerId={learnerId} initial={topicState} lines={displayedLines} topics={topics} selecting={selecting} organization={{ranges:organization.value?.ranges??[],busy:organization.busy||!organization.value,onOrganize:range=>{
          void organization.create(`sushua.live-transcript-edit:${learnerId}:${workspaceId}:${sessionId}:${range.startMs}:${range.endMs}`,{range});
        }}}
          enabled={enabled} paused={paused} failed={failed}/>
      }/>
    </ClassroomSelectionActions>
    {learningIssueMessage(organization.actionError)&&<p className="classroom-transcript-notice" role="alert">{uiText.error(learningIssueMessage(organization.actionError))}</p>}
  </section>;
});
