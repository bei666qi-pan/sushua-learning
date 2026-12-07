"use client";
import {useUiText} from '@/i18n/text';


import { memo } from "react";
import type { DraftQuestion, QType } from "@/lib/types";
import { TYPE_LABEL } from "@/lib/types";

const TYPES: QType[] = ["single", "multiple", "judge", "fill", "short"];

interface Props {
  q: DraftQuestion;
  index: number;
  issue: string;
  onPatch: (index: number, patch: Partial<DraftQuestion>) => void;
  onDelete: (index: number) => void;
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
      <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
    </svg>
  );
}

function QuestionEditCardImpl({ q, index, issue, onPatch, onDelete }: Props) {
 const uiText = useUiText();

  const patch = (value: Partial<DraftQuestion>) => onPatch(index, value);
  const isChoice = q.type === "single" || q.type === "multiple";

  return (
    <section aria-labelledby={`question-${index + 1}-editor`} className="review-editor-panel">
      <div className="review-editor-grid">
        <label className="review-field-label" htmlFor={`question-${index + 1}-type`}>{uiText("题型")}</label>
        <div className="grid gap-3 sm:grid-cols-2">
          <select
            id={`question-${index + 1}-type`}
            value={q.type}
            onChange={(e) => patch({ type: e.target.value as QType })}
            className="review-control"
          >
            {TYPES.map((type) => <option key={type} value={type}>{uiText(TYPE_LABEL[type])}</option>)}
          </select>
          <input
            value={q.chapter ?? ""}
            onChange={(e) => patch({ chapter: e.target.value })}
            placeholder={uiText("所属章节（可选）")}
            aria-label={uiText("所属章节")}
            className="review-control"
          />
        </div>

        <label className="review-field-label" htmlFor={`question-${index + 1}-stem`}>{uiText("题干")}</label>
        <div className="relative">
          <textarea
            id={`question-${index + 1}-stem`}
            value={q.stem}
            onChange={(e) => patch({ stem: e.target.value })}
            rows={Math.min(7, Math.max(4, Math.ceil(q.stem.length / 34)))}
            placeholder={uiText("输入题目内容")}
            className="review-control min-h-32 resize-y pb-8 text-[15px] leading-7"
          />
          <span className="pointer-events-none absolute bottom-3 right-3 text-[11px] text-ink-faint">{q.stem.length} {uiText("字")}</span>
        </div>

        {isChoice ? (
          <>
            <div className="flex items-center justify-between">
              <span className="review-field-label">{uiText("选项")}</span>
              <span className="text-[11px] text-ink-faint">{uiText("支持直接增删与修改")}</span>
            </div>
            <div className="space-y-2">
              {q.options.map((option, optionIndex) => (
                <div key={optionIndex} className="group flex items-center gap-2">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-paper text-xs font-semibold text-ink-soft">
                    {String.fromCharCode(65 + optionIndex)}
                  </span>
                  <input
                    value={option}
                    onChange={(e) => patch({ options: q.options.map((item, itemIndex) => itemIndex === optionIndex ? e.target.value : item) })}
                    aria-label={uiText("选项 {v0}", {v0: String(String.fromCharCode(65 + optionIndex))})}
                    placeholder={uiText("输入选项 {v0}", {v0: String(String.fromCharCode(65 + optionIndex))})}
                    className="review-control flex-1"
                  />
                  <button
                    type="button"
                    onClick={() => patch({ options: q.options.filter((_, itemIndex) => itemIndex !== optionIndex) })}
                    aria-label={uiText("删除选项 {v0}", {v0: String(String.fromCharCode(65 + optionIndex))})}
                    className="review-icon-button opacity-60 hover:border-bad/30 hover:bg-bad-soft hover:text-bad group-focus-within:opacity-100 group-hover:opacity-100"
                  >
                    <TrashIcon />
                  </button>
                </div>
              ))}
              {q.options.length < 8 ? (
                <button
                  type="button"
                  onClick={() => patch({ options: [...q.options, ""] })}
                  className="ml-11 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-pine hover:text-pine-deep"
                >
                  <span aria-hidden>＋</span> {uiText("添加选项")}</button>
              ) : null}
            </div>
          </>
        ) : null}

        <label className="review-field-label" htmlFor={`question-${index + 1}-answer`}>{uiText("正确答案")}</label>
        <div>
          {q.type === "single" ? (
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {q.options.map((_, optionIndex) => {
                const letter = String.fromCharCode(65 + optionIndex);
                const selected = q.answer.trim().toUpperCase() === letter;
                return (
                  <button
                    key={letter}
                    id={optionIndex === 0 ? `question-${index + 1}-answer` : undefined}
                    type="button"
                    onClick={() => patch({ answer: letter })}
                    aria-pressed={selected}
                    className={`answer-choice ${selected ? "answer-choice-selected" : ""}`}
                  >
                    {letter}
                  </button>
                );
              })}
            </div>
          ) : q.type === "multiple" ? (
            <input
              id={`question-${index + 1}-answer`}
              value={q.answer}
              onChange={(e) => patch({ answer: e.target.value.toUpperCase() })}
              placeholder={uiText("例如 ABD")}
              className="review-control uppercase"
            />
          ) : q.type === "judge" ? (
            <div id={`question-${index + 1}-answer`} className="grid grid-cols-2 gap-2">
              {["对", "错"].map((answer) => (
                <button key={answer} type="button" onClick={() => patch({ answer })} aria-pressed={q.answer === answer} className={`answer-choice ${q.answer === answer ? "answer-choice-selected" : ""}`}>
                  {uiText(answer)}
                </button>
              ))}
            </div>
          ) : (
            <textarea
              id={`question-${index + 1}-answer`}
              value={q.answer}
              onChange={(e) => patch({ answer: e.target.value })}
              rows={3}
              placeholder={q.type === "fill" ? uiText("输入标准答案，多个答案可用分隔符区分") : uiText("输入参考答案")}
              className="review-control resize-y leading-6"
            />
          )}
          {issue ? (
            <div className="mt-2 flex items-start gap-2 text-xs leading-5 text-warn" role="alert">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="mt-0.5 h-4 w-4 shrink-0" aria-hidden>
                <circle cx="10" cy="10" r="7.5" /><path d="M10 5.8v5M10 14.1h.01" strokeLinecap="round" />
              </svg>
              {issue}
            </div>
          ) : (
            <p className="mt-2 text-xs text-ok">{uiText("结构完整，可直接进入刷题")}</p>
          )}
        </div>
      </div>

      <div className="mt-7 border-t border-line pt-5">
        <button type="button" onClick={() => onDelete(index)} className="inline-flex items-center gap-1.5 text-xs text-ink-faint transition-colors hover:text-bad">
          <TrashIcon /> {uiText("删除本题")}</button>
      </div>
    </section>
  );
}

export const QuestionEditCard = memo(QuestionEditCardImpl);
