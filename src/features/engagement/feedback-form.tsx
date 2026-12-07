'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';


import Link from 'next/link';
import {useEffect, useRef, useState} from 'react';
import {FEEDBACK_CATEGORIES} from './api';

const guidance = {
 '数据问题': {placeholder:'请描述需要处理的数据问题，可附上数据操作编号。'},
 '使用问题': {placeholder:'你在哪一步遇到了问题？\n例如：上传课件后，识别出的流程图箭头方向反了。'},
 '功能建议': {placeholder:'你希望速刷增加或改进什么？\n例如：希望能按章节整理题目，方便考前集中复习。'},
 '其他意见': {placeholder:'有什么想告诉我们？\n好用的地方，或让你困惑的小细节，都可以写在这里。'},
};

export function FeedbackForm({initialCategory='使用问题'}:{initialCategory?:typeof FEEDBACK_CATEGORIES[number]}={}) {
 const uiText = useUiText();

 const [category, setCategory] = useState<typeof FEEDBACK_CATEGORIES[number]>(initialCategory);
 const [message, setMessage] = useState('');
 const [contact, setContact] = useState('');
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState('');
 const [invalid, setInvalid] = useState(false);
 const [receipt, setReceipt] = useState('');
 const pending = useRef<{id:string;fingerprint:string} | undefined>(undefined);
 const messageInput = useRef<HTMLTextAreaElement>(null);
 const confirmation = useRef<HTMLHeadingElement>(null);
 const writingAgain = useRef(false);
 const submitting = useRef(false);

 useEffect(() => {
  if (receipt) confirmation.current?.focus();
  else if (writingAgain.current) {messageInput.current?.focus(); writingAgain.current = false;}
 }, [receipt]);

 async function submit(event:React.FormEvent) {
  event.preventDefault();
  if (submitting.current) return;
  if (message.trim().length < 5) {
   setInvalid(true); setError('请至少写 5 个字，描述你遇到的问题或建议。');
   messageInput.current?.focus(); return;
  }
  const payload = {category, message:message.trim(), contact:contact.trim()};
  const fingerprint = JSON.stringify(payload);
  if (pending.current?.fingerprint !== fingerprint) pending.current = {id:crypto.randomUUID(), fingerprint};
  const id = pending.current.id;
  submitting.current = true; setBusy(true); setError(''); setInvalid(false);
  try {
   const response = await fetch('/api/v1/feedback', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({id, ...payload}), signal:AbortSignal.timeout(15000),
   });
   if (!response.ok) throw new Error(response.status === 429 ? '提交有些频繁，请一小时后再试。' : '暂时未能确认提交。内容已保留，可以重试。');
   const body = await response.json();
   if (body.data?.id !== id) throw new Error('暂时未能确认提交。内容已保留，可以重试。');
   setReceipt(id); setMessage(''); setContact(''); pending.current = undefined;
  } catch (caught) {
   setError(caught instanceof Error && caught.name === 'Error' ? caught.message : '网络暂时不可用。内容已保留，可以重试。');
  } finally {submitting.current = false; setBusy(false);}
 }

 return <section className="feedback-panel">
  {receipt ? <div className="feedback-success">
   <span aria-hidden="true" className="feedback-success-mark">✓</span>
   <h2 ref={confirmation} tabIndex={-1}>{uiText("意见已收到")}</h2>
   <p>{uiText("谢谢你，帮助速刷更好用。")}</p>
   <div className="feedback-receipt"><span>{uiText("反馈编号")}</span><code>{receipt}</code></div>
   <div className="feedback-success-actions">
    <Link href="/" className="feedback-primary">{uiText("返回首页")}</Link>
    <button type="button" className="feedback-secondary" onClick={() => {writingAgain.current = true; setReceipt(''); setCategory('使用问题');}}>{uiText("再写一条")}</button>
   </div>
  </div> : <form onSubmit={submit} noValidate aria-label={uiText("用户意见")} aria-busy={busy}>
   <fieldset className="feedback-types" disabled={busy}>
    <legend>{uiText("你想反馈什么？")}</legend>
    <div className="feedback-type-options">
     {FEEDBACK_CATEGORIES.map(value => <label key={value} className="feedback-type">
      <input type="radio" name="feedback-category" value={value} checked={category === value} onChange={() => setCategory(value)}/>
      <strong>{value}</strong>
     </label>)}
    </div>
   </fieldset>
   <div className="feedback-field">
    <label htmlFor="feedback-message">{uiText("问题或建议")}<span className="feedback-optional">{uiText("必填")}</span></label>
    <textarea ref={messageInput} id="feedback-message" value={message} disabled={busy}
     onChange={event => {setMessage(event.target.value); if (invalid) {setInvalid(false); setError('');}}}
     maxLength={3000} required rows={6} aria-invalid={invalid}
     aria-describedby={`feedback-help${invalid ? ' feedback-error' : ''}`}
     placeholder={guidance[category].placeholder}/>
    <div className="feedback-input-footer"><p id="feedback-help">{uiText("至少 5 字，请勿填写密码或私密资料。")}</p><span aria-label={uiText("已输入 {v0} 字，最多 3000 字", {v0: String(message.length)})}>{message.length}<span> / 3000</span></span></div>
    {invalid && <p id="feedback-error" role="alert" className="feedback-error">{uiText.error(error)}</p>}
   </div>
   <div className="feedback-field feedback-contact">
    <label htmlFor="feedback-contact">{uiText("联系方式")}<span className="feedback-optional">{uiText("选填")}</span></label>
    <input id="feedback-contact" value={contact} disabled={busy} onChange={event => setContact(event.target.value)}
     maxLength={120} aria-describedby="feedback-contact-help" placeholder={uiText("邮箱、微信号或其他联系方式")}/>
    <p id="feedback-contact-help" className="feedback-guidance">{uiText("方便我们进一步了解情况，不会公开展示。")}</p>
   </div>
   {error && !invalid && <p id="feedback-error" role="alert" className="feedback-error">{uiText.error(error)}</p>}
   <div className="feedback-submit-row">
    <button type="submit" disabled={busy} className="feedback-primary">{busy ? uiText("正在提交…") : error && !invalid ? uiText("重新提交") : uiText("提交意见")}</button>
   </div>
  </form>}
 </section>;
}
