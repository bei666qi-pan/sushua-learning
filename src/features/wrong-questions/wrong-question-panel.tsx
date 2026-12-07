'use client';
import {useUiText} from '@/i18n/text';

import type {ReviewScope} from '../courses/review-scope';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { appendWrongQuestionPage, loadWrongQuestionPage } from './wrong-question-client';
import { WrongQuestionCard } from './wrong-question-card';
import {PageHeading,EmptyState} from '@/components/study/primitives';
import type { WrongQuestion } from './wrong-question-read-module';
import {ArrowLeft} from 'lucide-react';

export function WrongQuestionPanel({ workspaceId, practiceEnabled = false, variantsEnabled=false,courseReview=false,scope,embedded=false,learnerId }: { workspaceId: string; practiceEnabled?: boolean;variantsEnabled?:boolean;courseReview?:boolean;scope?:ReviewScope;embedded?:boolean;learnerId?:string }) {
 const uiText = useUiText();

  const [items, setItems] = useState<WrongQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [historyChanged, setHistoryChanged] = useState(false);
  const savedItems = useRef<WrongQuestion[]>([]);
  const [cursor, setCursor] = useState<string>();
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async (next?: string) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError(false);
    try {
      const page = await loadWrongQuestionPage({ workspaceId,scope,learnerId,cursor: next,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
      if (controller.signal.aborted) return;
      if (next && page.nextCursor === next) throw new Error('wrong_question_cursor_loop');
      const merged = next ? appendWrongQuestionPage(savedItems.current, page.items) : page.items;
      savedItems.current = merged;
      setItems(merged);
      setHistoryChanged(false);
      setCursor(page.nextCursor);
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(true);
        if (caught instanceof Error && ['wrong_question_history_changed', 'wrong_question_cursor_loop'].includes(caught.message)) setHistoryChanged(true);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [workspaceId,scope,learnerId]);
  useEffect(() => { void load(); return () => active.current?.abort(); }, [load]);
  const Container=embedded?'section':'main';
  return <Container className="study-shell review-wrong-page">
    {!embedded&&<><Link href={courseReview?`/courses/${workspaceId}?tab=cards`:'/workspaces'} className="review-back"><ArrowLeft aria-hidden="true"/>{courseReview?uiText("返回复习"):uiText("返回学习记录")}</Link>
    <PageHeading title={uiText("错题回顾")}/></>}
    <WrongQuestionList practiceHref={courseReview?`/courses/${workspaceId}?tab=practice`:undefined} items={items} loading={loading} error={error} practiceEnabled={practiceEnabled} variantsEnabled={variantsEnabled} historyChanged={historyChanged} nextCursor={cursor} onLoad={() => void load(historyChanged ? undefined : cursor)} />
  </Container>;
}

export function WrongQuestionList({ items, loading, error, practiceEnabled = false, variantsEnabled=false, historyChanged = false, nextCursor, onLoad,practiceHref='/workspaces' }: {
  practiceHref?:string;items: WrongQuestion[]; loading: boolean; error: boolean; practiceEnabled?: boolean;variantsEnabled?:boolean; historyChanged?: boolean; nextCursor?: string; onLoad: () => void;
}) {
 const uiText = useUiText();

  return <section aria-label={uiText("错题列表")} aria-busy={loading} className="review-wrong-list">
    {items.map(item => <WrongQuestionCard key={item.questionId} item={item} practiceEnabled={practiceEnabled} variantsEnabled={variantsEnabled} />)}
    {loading && <p role="status">{uiText("正在读取错题…")}</p>}
    {error && <div role="alert" className="rounded-xl border border-line bg-card p-4">
      <p>{historyChanged ? uiText("记录在分页期间发生变化，当前列表可能不完整。请从头重新读取。") : uiText("错题记录暂时未能读出。已显示的记录仍保留，请重试。")}</p>
      <button type="button" disabled={loading} onClick={onLoad} className="mt-2 min-h-11 rounded-lg border border-line px-4 text-pine">{historyChanged ? uiText("从头重新读取") : uiText("重试")}</button>
    </div>}
    {!loading && !error && items.length === 0 && <EmptyState mascot={false} title={uiText("暂无错题记录")}><Link href={practiceHref} className="study-outline-button">{uiText("开始练习")}</Link></EmptyState>}
    {!loading && !error && nextCursor && <button type="button" onClick={onLoad} className="min-h-11 rounded-lg bg-pine px-4 text-white">{uiText("读取更多错题")}</button>}
  </section>;
}
