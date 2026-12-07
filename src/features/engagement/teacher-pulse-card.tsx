'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

/**
 * 与小团子对话后的「写下你的想法」反馈卡片
 *
 * 设计意图：
 * - 一次提问 → 一次回答：用户自己写，而不是预设选项
 * - 每一份反馈都有「一次」机会：写入后只读一次；下次开启新会话默认收起
 * - 直接走全站反馈接口（/api/v1/feedback），后端已有幂等 + 限流
 */
import {useEffect, useRef, useState} from 'react';

const FEEDBACK_CATEGORY = '其他意见';
const MIN_MESSAGE = 5;
const MAX_MESSAGE = 600;
const MAX_CONTACT = 80;
const STORE_KEY = 'sushua:teacher-pulse-feedback';

type Phase = 'idle' | 'editing' | 'submitting' | 'done' | 'skipped' | 'error';

function loadStored(): {phase: Phase; id: string} {
 try {
  const raw = localStorage.getItem(STORE_KEY);
  if (!raw) return {phase: 'idle', id: crypto.randomUUID()};
  const parsed = JSON.parse(raw);
  if (parsed?.phase === 'done' || parsed?.phase === 'skipped') {
   return {phase: parsed.phase, id: parsed.id || crypto.randomUUID()};
  }
  return {phase: 'idle', id: parsed?.id || crypto.randomUUID()};
 } catch {
  return {phase: 'idle', id: crypto.randomUUID()};
 }
}

function saveStored(id: string, phase: Phase) {
 try { localStorage.setItem(STORE_KEY, JSON.stringify({id, phase})); } catch {}
}

export function TeacherPulseCard({onSubmit}:{
 onSubmit?: (note: string) => Promise<void>
}) {
 const uiText = useUiText();

 const init = useRef<{phase: Phase; id: string} | null>(null);
 if (!init.current) init.current = loadStored();
 const idRef = useRef(init.current.id);
 const [phase, setPhase] = useState<Phase>(init.current.phase);
 const [message, setMessage] = useState('');
 const [contact, setContact] = useState('');
 const [error, setError] = useState('');
 const [invalid, setInvalid] = useState(false);
 const textareaRef = useRef<HTMLTextAreaElement>(null);
 const submitting = useRef(false);

 useEffect(() => {
  if (phase === 'editing') {
   const id = window.setTimeout(() => textareaRef.current?.focus(), 60);
   return () => window.clearTimeout(id);
  }
 }, [phase]);

 if (phase === 'done' || phase === 'skipped') {
  return <div className="teacher-pulse teacher-pulse-feedback" role="status">
   <span className="teacher-pulse-feedback-mark" aria-hidden="true">
    {phase === 'done' ? '✓' : uiText("好")}
   </span>
   <p>{phase === 'done' ? uiText("这条反馈已经悄悄记下，谢谢你。") : uiText("好的，这次就先到这里。")}</p>
  </div>;
 }

 if (phase !== 'editing' && phase !== 'submitting') {
  return <div className="teacher-pulse teacher-pulse-invite" role="group" aria-label={uiText("小团子想听你的想法")}>
   <p className="teacher-pulse-headline">{uiText("聊到这里了～")}</p>
   <p className="teacher-pulse-sub">{uiText("你对速刷网站有什么建议吗？都可以和小团子说说，小团子特别想知道")}</p>
   <div className="teacher-pulse-actions">
    <button type="button" className="teacher-pulse-primary" disabled={submitting.current}
     onClick={() => setPhase('editing')}>{uiText("写一句")}</button>
    <button type="button" className="teacher-pulse-skip" disabled={submitting.current}
     onClick={() => {saveStored(idRef.current, 'skipped'); setPhase('skipped');}}>{uiText("这次先不说")}</button>
   </div>
  </div>;
 }

 async function submit() {
  if (submitting.current) return;
  const trimmed = message.trim();
  if (trimmed.length < MIN_MESSAGE) {
   setInvalid(true);
   setError(`请至少写 ${MIN_MESSAGE} 个字，说说你的真实想法。`);
   textareaRef.current?.focus();
   return;
  }
  if (contact.length > MAX_CONTACT) {
   setInvalid(true);
   setError(`联系方式不能超过 ${MAX_CONTACT} 字。`);
   return;
  }
  submitting.current = true;
  setPhase('submitting');
  setError('');
  setInvalid(false);
  try {
   const response = await fetch('/api/v1/feedback', {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    credentials: 'same-origin',
    body: JSON.stringify({id: idRef.current, category: FEEDBACK_CATEGORY, message: trimmed, contact: contact.trim()}),
    signal: AbortSignal.timeout(15000),
   });
   const body = await response.json().catch(() => ({}));
   if (!response.ok) {
    const code = typeof body?.error?.code === 'string' ? body.error.code : '';
    if (code === 'feedback_rate_limited') {
     throw new Error('提交有些频繁，请一小时后再试。');
    }
    if (code === 'feedback_conflict') {
     throw new Error('这条反馈刚才已记下了，请刷新后继续。');
    }
    throw new Error('暂时未能确认提交。内容已保留，可以重试。');
   }
   if (body.data?.id !== idRef.current) {
    throw new Error('暂时未能确认提交。内容已保留，可以重试。');
   }
   if (onSubmit) await onSubmit(trimmed).catch(() => {});
   saveStored(idRef.current, 'done');
   setMessage('');
   setContact('');
   setPhase('done');
  } catch (caught) {
   setPhase('editing');
   setError(caught instanceof Error ? caught.message : '网络暂时不可用。内容已保留，可以重试。');
  } finally {
   submitting.current = false;
  }
 }

 const remaining = MAX_MESSAGE - message.length;

 return <form className="teacher-pulse teacher-pulse-feedback"
  onSubmit={event => {event.preventDefault(); void submit();}}
  aria-label={uiText("向小团子老师写下你的想法")}
  aria-busy={phase === 'submitting'}>
  <p className="teacher-pulse-headline">{uiText("写下你想说的")}</p>
  <p className="teacher-pulse-sub">{uiText("这次只问这一次，写多少都行。可以是夸夸、吐槽、想要的功能。")}</p>
  <label className="teacher-pulse-label" htmlFor="teacher-pulse-message">
   <span className="sr-only">{uiText("你的想法")}</span>
   <textarea
    id="teacher-pulse-message"
    ref={textareaRef}
    className="teacher-pulse-textarea"
    value={message}
    maxLength={MAX_MESSAGE}
    rows={4}
    required
    aria-invalid={invalid}
    aria-describedby={invalid ? 'teacher-pulse-error' : 'teacher-pulse-help'}
    placeholder={uiText("说说你对小团子老师、对速刷的真实感受，5–600 字。")}
    disabled={phase === 'submitting'}
    onChange={event => {
     setMessage(event.target.value);
     if (invalid) {setInvalid(false); setError('');}
    }}
   />
  </label>
  <div className="teacher-pulse-foot">
   <p id="teacher-pulse-help" className="teacher-pulse-help">{uiText("至少")}{MIN_MESSAGE} {uiText("字，可以提问题、说感受、给建议。")}</p>
   <span aria-label={uiText("已输入 {v0} 字，最多 {v1} 字", {v0: String(message.length),v1: String(MAX_MESSAGE)})}
    className={`teacher-pulse-counter ${remaining < 0 ? 'is-over' : ''}`}>
    {message.length}<span> / {MAX_MESSAGE}</span>
   </span>
  </div>
  <details className="teacher-pulse-contact">
   <summary>{uiText("留下联系方式（可选）")}</summary>
   <input
    id="teacher-pulse-contact"
    className="teacher-pulse-input"
    value={contact}
    maxLength={MAX_CONTACT}
    type="text"
    placeholder={uiText("邮箱或微信号，方便我们回信")}
    disabled={phase === 'submitting'}
    onChange={event => setContact(event.target.value)}
   />
   <p className="teacher-pulse-help">{uiText("不会公开，也不会用来发广告。")}</p>
  </details>
  {error && <p id="teacher-pulse-error" role="alert" className="teacher-pulse-error">{uiText.error(error)}</p>}
  <div className="teacher-pulse-actions">
   <button type="button" className="teacher-pulse-skip" disabled={phase === 'submitting'}
    onClick={() => {saveStored(idRef.current, 'skipped'); setPhase('skipped');}}>{uiText("这次先不说")}</button>
   <button type="submit" className="teacher-pulse-primary" disabled={phase === 'submitting'}>
    {phase === 'submitting' ? uiText("正在送出…") : error ? uiText("重新送出") : uiText("送出")}
   </button>
  </div>
 </form>;
}
