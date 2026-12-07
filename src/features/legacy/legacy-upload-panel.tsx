"use client";
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';


import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DraftQuestion, Visibility } from "@/lib/types";
import type { ParseMode, ParseStats, QuestionMeta } from "@/lib/import-types";
import { TYPE_LABEL } from "@/lib/types";
import { rememberBank } from "@/features/quiz/bank-bookmarks";
import { useStudyLibrary } from "@/features/workspace/use-study-library";
import { QuestionEditCard } from "@/components/question-edit-card";

type Step = "pick" | "parsing" | "confirm" | "saving";
type ReviewFilter = "all" | "issues";
type MobilePane = "questions" | "edit";
type DeletedQuestion = { question: DraftQuestion; meta?: QuestionMeta; index: number };
type ParseSource = { kind: "file"; file: File } | { kind: "text"; text: string; filename: string };
type ParseResponse = {
  filename?: string;
  questions: DraftQuestion[];
  questionMeta?: QuestionMeta[];
  stats?: ParseStats;
};

const VIS_OPTIONS: Array<{ v: Visibility; label: string; desc: string }> = [
  { v: "private", label: "私有", desc: "只有你（本机）能看到" },
  { v: "unlisted", label: "链接可见", desc: "拿到链接的同学都能刷" },
  { v: "public", label: "公开", desc: "出现在首页题库广场" },
];

const AI_REASON_LABEL: Record<string, string> = {
  ai_not_configured: "AI 服务尚未配置",
  budget_breaker: "AI 预算保护已触发",
  rate_limited: "AI 使用次数已达上限",
  ai_failed: "AI 服务暂时不可用",
  invalid_ai_response: "AI 返回格式异常",
  empty_ai_response: "AI 未返回可用题目",
  repair_limit: "部分疑难题尚未处理",
};

function questionIssue(q: DraftQuestion): string {
  if (!q.stem.trim()) return "题干为空，请补充题目内容";
  if (q.type === "single" || q.type === "multiple") {
    const validOptions = q.options.filter((option) => option.trim());
    if (validOptions.length < 2) return "有效选项不足，请至少保留两个选项";
    if (!q.answer.trim()) return "尚未设置正确答案";
    const letters = q.answer.toUpperCase().replace(/[^A-H]/g, "");
    if (!letters || [...letters].some((letter) => letter.charCodeAt(0) - 65 >= q.options.length)) return "答案与现有选项不匹配";
  } else if (!q.answer.trim()) {
    return "尚未填写参考答案";
  }
  return "";
}

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
      <path d={direction === "left" ? "m12.5 4-6 6 6 6" : "m7.5 4 6 6-6 6"} />
    </svg>
  );
}

function StatusIcon({ hasIssue }: { hasIssue: boolean }) {
 const uiText = useUiText();

  return hasIssue ? (
    <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-label={uiText("待处理")} />
  ) : (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4 shrink-0 text-ok" aria-label={uiText("结构完整")}>
      <circle cx="10" cy="10" r="7.5" /><path d="m6.7 10 2.1 2.2 4.7-4.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function QuestionPreview({ q, index }: { q: DraftQuestion; index: number }) {
 const uiText = useUiText();

  const [showAnswer, setShowAnswer] = useState(true);
  const isChoice = q.type === "single" || q.type === "multiple";

  return (
    <aside className="review-preview-panel" aria-labelledby="preview-title">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 id="preview-title" className="text-sm font-semibold">{uiText("刷题效果预览")}</h2>

        </div>
        <button type="button" onClick={() => setShowAnswer((value) => !value)} aria-pressed={showAnswer} className="review-subtle-button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4" aria-hidden>
            <path d="M2.8 12s3.4-5.5 9.2-5.5 9.2 5.5 9.2 5.5-3.4 5.5-9.2 5.5S2.8 12 2.8 12Z" /><circle cx="12" cy="12" r="2.3" />
          </svg>
          {showAnswer ? uiText("隐藏答案") : uiText("显示答案")}
        </button>
      </div>

      <div className="preview-question-card">
        <div className="flex items-center gap-2">
          <span className="font-display text-2xl font-bold">{index + 1}.</span>
          <span className="rounded-md bg-pine-soft px-2 py-1 text-[11px] font-medium text-pine">{uiText(TYPE_LABEL[q.type])}{uiText("题")}</span>
        </div>
        <p className="mt-5 whitespace-pre-wrap font-display text-lg font-bold leading-8 text-ink">
          {q.stem.trim() || uiText("题干将显示在这里")}
        </p>

        {isChoice ? (
          <div className="mt-6 space-y-2.5">
            {q.options.map((option, optionIndex) => (
              <div key={optionIndex} className="flex min-h-14 items-center gap-3 rounded-xl border border-line-strong bg-card px-3.5 py-3 text-sm leading-6">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line-strong font-display font-bold">
                  {String.fromCharCode(65 + optionIndex)}
                </span>
                <span className={option.trim() ? "text-ink" : "text-ink-faint"}>{option.trim() || uiText("空选项")}</span>
              </div>
            ))}
          </div>
        ) : q.type === "judge" ? (
          <div className="mt-6 grid grid-cols-2 gap-3">
            {["对", "错"].map((item) => <div key={item} className="rounded-xl border border-line-strong bg-card px-4 py-3 text-center text-sm">{uiText(item)}</div>)}
          </div>
        ) : (
          <div className="mt-6 min-h-24 rounded-xl border border-dashed border-line-strong bg-card p-4 text-sm text-ink-faint">{uiText("作答区域")}</div>
        )}

        <div className="mt-7 border-t border-dashed border-line-strong pt-5 text-sm">
          <span className="text-ink-soft">{uiText("答案：")}</span>
          <span className={`font-semibold ${q.answer.trim() ? "text-pine" : "text-warn"}`}>
            {showAnswer ? (q.answer.trim() || uiText("待补充")) : "••••"}
          </span>
        </div>
      </div>
    </aside>
  );
}

export default function UploadPage({initialImport,onBack}:{initialImport?:{file:File;data:ParseResponse};onBack?:()=>void}={}) {
 const uiText = useUiText();

  const library=useStudyLibrary(false),bankIdentity=library.enabled?library.learnerId:'local-browser';
  const router = useRouter();
  const [step, setStep] = useState<Step>("pick");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [questions, setQuestions] = useState<DraftQuestion[]>([]);
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("private");
  const [aiNote, setAiNote] = useState("");
  const [questionMeta, setQuestionMeta] = useState<QuestionMeta[]>([]);
  const [parseStats, setParseStats] = useState<ParseStats | null>(null);
  const [aiBusy, setAiBusy] = useState<ParseMode | null>(null);
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [mobilePane, setMobilePane] = useState<MobilePane>("edit");
  const [deletedQuestion, setDeletedQuestion] = useState<DeletedQuestion | null>(null);
  const previewRef = useRef<HTMLDialogElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const closePreview = () => previewRef.current?.close();
  const fileRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<ParseSource | null>(null);
  const editedBlockIds = useRef(new Set<string>());
  const deletedBlockIds = useRef(new Set<string>());

  const handleParsed = useCallback((data: ParseResponse, mode: ParseMode) => {
    setParseStats(data.stats ?? null);
    if (!data.questions?.length) {
      setRecoveryAvailable(true);
      setError("快速解析没能切出题目。可以直接尝试 AI 全文解析，或检查文件里是否有清晰的题号与答案标注。");
      setStep(initialImport ? "confirm" : "pick");
      return;
    }
    setQuestions(data.questions);
    setQuestionMeta(data.questionMeta ?? data.questions.map((_, index) => ({
      source: "rule", confidence: "high", warnings: [], rawBlockId: `legacy-${index + 1}`, needsReview: false,
    })));
    setTitle((value) => value || data.filename || "我的题库");
    if (data.stats?.aiQuestionCount) setAiNote(`AI 已生成或修改 ${data.stats.aiQuestionCount} 道题，请重点核对`);
    else if (data.stats?.aiSkipReason) setAiNote(`${AI_REASON_LABEL[data.stats.aiSkipReason] ?? "AI 未能完成"}，已保留原解析结果`);
    else setAiNote("");
    if (mode !== "repair" && !data.stats?.aiSkipReason) {
      editedBlockIds.current.clear();
      deletedBlockIds.current.clear();
    }
    if (mode === "repair" || mode === "full_ai") setFilter("issues");
    setRecoveryAvailable(false);
    setSelectedIndex(0);
    setStep("confirm");
  }, [initialImport]);

  const uploadFile = useCallback(async (file: File) => {
    setError("");
    if (!/\.txt$/i.test(file.name)) {
      setError("独立切题入口仅支持 .txt；PDF / Word 请走资料上传并由解析服务读取");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError("文件超过 20MB 限制");
      return;
    }
    setStep("parsing");
    sourceRef.current = { kind: "file", file };
    try {
      const text = await file.text();
      sourceRef.current = { kind: "text", text, filename: file.name.replace(/\.txt$/i, "") };
      const response = await fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, filename: file.name.replace(/\.txt$/i, ""), mode: "fast" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "解析失败");
      handleParsed(data, "fast");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "解析失败，请重试");
      setStep("pick");
    }
  }, [handleParsed]);

  const initializedImport=useRef(false);
  useEffect(()=>{
    if(initialImport&&!initializedImport.current){
      initializedImport.current=true;
      sourceRef.current={kind:'file',file:initialImport.file};
      handleParsed(initialImport.data,'fast');
    }
  },[initialImport,handleParsed]);

  const runAiParse = useCallback(async (mode: "repair" | "full_ai") => {
    const source = sourceRef.current;
    if (!source || aiBusy) return;
    if (mode === "full_ai" && questions.length > 0 && !window.confirm("AI 全文重解析会替换当前解析结果。已手动编辑的内容不会自动合并，确定继续吗？")) return;
    const recovering = step === "pick";
    setAiBusy(mode);
    setError("");
    if (recovering) setStep("parsing");
    try {
      const shared = {
        mode,
        confirmFullAi: mode === "full_ai",
        currentQuestions: questions,
        currentQuestionMeta: questionMeta,
        editedBlockIds: [...editedBlockIds.current],
        deletedBlockIds: [...deletedBlockIds.current],
      };
      const text = source.kind === "file" ? await source.file.text() : source.text;
      const filename = source.kind === "file" ? source.file.name.replace(/\.txt$/i, "") : source.filename;
      const response = await fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...shared, text, filename }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "AI 解析失败");
      handleParsed(data, mode);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "AI 解析失败，原结果未受影响");
      setStep(recovering ? "pick" : "confirm");
    } finally {
      setAiBusy(null);
    }
  }, [aiBusy, questionMeta, questions, step, handleParsed]);

  const save = useCallback(async () => {
    if (!title.trim() || questions.length === 0 || step === "saving") return;
    setStep("saving");
    setError("");
    try {
      const response = await fetch("/api/banks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, visibility, questions }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "保存失败");
      localStorage.setItem(`sushua:owner:${data.slug}`, data.ownerKey);
      rememberBank({ slug: data.slug, title, count: questions.length },bankIdentity);
      router.push(`/b/${data.slug}?created=1`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败，请重试");
      setStep("confirm");
    }
  }, [bankIdentity, questions, router, step, title, visibility]);

  const patchQ = useCallback((index: number, patch: Partial<DraftQuestion>) => {
    setQuestions((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
    setQuestionMeta((items) => items.map((item, itemIndex) => {
      if (itemIndex !== index) return item;
      editedBlockIds.current.add(item.rawBlockId);
      return { ...item, needsReview: false };
    }));
  }, []);

  const deleteQ = useCallback((index: number) => {
    const question = questions[index];
    const meta = questionMeta[index];
    const nextItems = questions.filter((_, itemIndex) => itemIndex !== index);
    if (question) setDeletedQuestion({ question, meta, index });
    if (meta) deletedBlockIds.current.add(meta.rawBlockId);
    setQuestions(nextItems);
    setQuestionMeta((items) => items.filter((_, itemIndex) => itemIndex !== index));
    setSelectedIndex((current) => Math.min(current > index ? current - 1 : current, Math.max(nextItems.length - 1, 0)));
  }, [questionMeta, questions]);

  const undoDelete = useCallback(() => {
    if (!deletedQuestion) return;
    setQuestions((items) => {
      const nextItems = [...items];
      nextItems.splice(Math.min(deletedQuestion.index, items.length), 0, deletedQuestion.question);
      return nextItems;
    });
    setQuestionMeta((items) => {
      const nextItems = [...items];
      const restoredMeta = deletedQuestion.meta ?? { source: "manual", confidence: "high", warnings: [], rawBlockId: `restored-${Date.now()}`, needsReview: false };
      nextItems.splice(Math.min(deletedQuestion.index, items.length), 0, restoredMeta);
      deletedBlockIds.current.delete(restoredMeta.rawBlockId);
      return nextItems;
    });
    setSelectedIndex(deletedQuestion.index);
    setFilter("all");
    setDeletedQuestion(null);
  }, [deletedQuestion]);

  const issues = useMemo(() => questions.map((question, index) => questionIssue(question) || (questionMeta[index]?.needsReview ? "AI 或低置信解析结果，请人工核对" : "")), [questionMeta, questions]);
  const issueCount = issues.reduce((count, issue) => count + (issue ? 1 : 0), 0);
  const repairableCount = useMemo(() => {
    const blockIds = new Set(questionMeta.filter((meta) => meta.source === "rule" && meta.confidence === "low").map((meta) => meta.rawBlockId));
    return blockIds.size + (parseStats?.unrecognizedBlockCount ?? 0);
  }, [parseStats?.unrecognizedBlockCount, questionMeta]);
  const selectedQuestion = questions[Math.min(selectedIndex, Math.max(questions.length - 1, 0))];
  const visibleIndexes = useMemo(() => questions.flatMap((_, index) => filter === "all" || issues[index] ? [index] : []), [filter, issues, questions]);
  const chapters = useMemo(() => {
    const groups: Array<{ title: string; indexes: number[] }> = [];
    visibleIndexes.forEach((index) => {
      const chapter = questions[index].chapter?.trim() || "未分章节";
      const last = groups.at(-1);
      if (last?.title === chapter) last.indexes.push(index);
      else groups.push({ title: chapter, indexes: [index] });
    });
    return groups;
  }, [questions, visibleIndexes]);

  const selectQuestion = useCallback((index: number, pane: MobilePane = "edit") => {
    setSelectedIndex(index);
    setMobilePane(pane);
  }, []);

  const addQuestion = useCallback(() => {
    setQuestions((items) => {
      const nextIndex = items.length;
      setSelectedIndex(nextIndex);
      return [...items, { type: "single", stem: "", options: ["", "", "", ""], answer: "", chapter: items.at(-1)?.chapter ?? "" }];
    });
    setQuestionMeta((items) => [...items, { source: "manual", confidence: "high", warnings: [], rawBlockId: `manual-${Date.now()}`, needsReview: false }]);
    setFilter("all");
    setMobilePane("edit");
  }, []);

  useEffect(() => {
    if (step !== "confirm") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        setSelectedIndex((current) => Math.min(current + 1, questions.length - 1));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [questions.length, save, step]);

  if(initialImport&&step==="pick")return <p role="status">{uiText("正在打开题目核对页…")}</p>;
  if (step === "pick" || step === "parsing") {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
        <div className="mb-8 flex items-center gap-2 text-sm" aria-label={uiText("上传进度")}>
          {["上传文件", "人工复核", "开始刷题"].map((label, index) => (
            <div key={label} className="flex items-center gap-2">
              {index > 0 ? <span className="h-px w-6 bg-line-strong" /> : null}
              <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${index === 0 ? "bg-pine text-white" : "border border-line-strong text-ink-faint"}`}>{index + 1}</span>
              <span className={index === 0 ? "font-medium" : "text-ink-faint"}>{uiText(label)}</span>
            </div>
          ))}
        </div>
        {error ? <div className="mb-5 rounded-lg border border-bad/30 bg-bad-soft px-4 py-3 text-sm text-bad" role="alert">{uiText.error(error)}</div> : null}
        <div className="fade-up">
          <h1 className="font-display text-3xl font-bold">{uiText("上传题库")}</h1>
          <p className="mt-2 text-sm text-ink-soft">{uiText("独立切题入口仅支持 .txt，最大 20MB。PDF / Word 请走资料上传。")}</p>
          <div
            onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => { event.preventDefault(); setDragOver(false); const file = event.dataTransfer.files?.[0]; if (file) void uploadFile(file); }}
            onClick={() => { if (step === "pick") fileRef.current?.click(); }}
            onKeyDown={(event) => {
              if (step !== "pick" || (event.key !== "Enter" && event.key !== " ")) return;
              event.preventDefault();
              fileRef.current?.click();
            }}
            role="button"
            tabIndex={step === "pick" ? 0 : -1}
            aria-disabled={step !== "pick"}
            className={`mt-6 flex min-h-56 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine ${dragOver ? "border-pine bg-pine-soft" : "border-line-strong bg-card hover:border-pine"}`}
          >
            {step === "parsing" ? (
              <><div className="h-8 w-8 animate-spin rounded-full border-2 border-line-strong border-t-pine" /><p className="mt-4 text-sm text-ink-soft">{uiText("正在切题，大文件可能要十几秒…")}</p></>
            ) : (
              <><div className="font-display text-4xl text-pine">⇪</div><p className="mt-3 text-base font-medium">{uiText("把题库文字文件拖到这里，或点击选择")}</p><p className="mt-1 text-xs text-ink-faint">{uiText("仅 TXT；PDF / Word 请走资料上传")}</p></>
            )}
            <input ref={fileRef} type="file" accept=".txt" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadFile(file); event.target.value = ""; }} />
          </div>
          {recoveryAvailable && sourceRef.current ? (
            <button type="button" onClick={() => void runAiParse("full_ai")} disabled={Boolean(aiBusy)} className="mt-4 min-h-10 rounded-lg bg-pine px-4 text-sm font-semibold text-white disabled:opacity-50">
              {aiBusy === "full_ai" ? uiText("AI 正在解析…") : uiText("使用 AI 全文解析")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="review-page fade-up">
      <header className="review-compact-header">
        <div className="review-heading-row">
          <h1 id="review-heading">{uiText("人工复核")}</h1>
          <div className="review-header-actions">
            <select value={visibility} onChange={(event) => setVisibility(event.target.value as Visibility)} className="review-visibility-select" aria-label={uiText("可见范围")}>
              {VIS_OPTIONS.map((option) => <option key={option.v} value={option.v}>{option.label}</option>)}
            </select>
            <details className="review-actions-menu">
              <summary>{uiText("更多操作")}</summary>
              <div className="review-actions-popover">
                <button type="button" onClick={() => onBack ? onBack() : setStep("pick")}>{uiText("重新上传")}</button>
                {repairableCount > 0 ? <button type="button" onClick={() => void runAiParse("repair")} disabled={Boolean(aiBusy)}>
                  {aiBusy === "repair" ? uiText("AI 修复中…") : uiText("AI 修复 {v0} 道疑难题", {v0: String(repairableCount)})}
                </button> : null}
                <button type="button" onClick={() => void runAiParse("full_ai")} disabled={Boolean(aiBusy)}>{uiText("AI 全文重解析")}</button>
                <p>{uiText("重解析会替换当前结果，执行前需要确认。")}</p>
              </div>
            </details>
            <button type="button" onClick={() => void save()} disabled={step === "saving" || !title.trim() || questions.length === 0} className="review-save-button">
              {step === "saving" ? uiText("保存中…") : uiText("保存题库")}
            </button>
          </div>
        </div>
        <div className="review-bank-row">
          <label htmlFor="bank-title" className="sr-only">{uiText("题库名称")}</label>
          <input id="bank-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} className="review-title-input" aria-label={uiText("题库名称")} />
          <p className="review-count" aria-live="polite">{uiText("共")}{questions.length} {uiText("题 · 待核对")}{issueCount} {uiText("题")}</p>
        </div>
      </header>
      {error ? <div className="review-error" role="alert">{uiText.error(error)}</div> : null}
      {aiBusy || aiNote ? <p className="review-ai-notice" role="status">{aiBusy ? (aiBusy === "repair" ? uiText("AI 修复中，请稍候…") : uiText("AI 正在重新解析，请稍候…")) : aiNote}</p> : null}

      <div className="review-mobile-tabs" aria-label={uiText("校对工作区")}>
        {(["questions", "edit"] as MobilePane[]).map((pane) => (
          <button key={pane} type="button" aria-pressed={mobilePane === pane} aria-controls={`review-panel-${pane}`} onClick={() => setMobilePane(pane)} className={mobilePane === pane ? "active" : ""}>
            {pane === "questions" ? uiText("题目列表") : uiText("编辑题目")}
          </button>
        ))}
      </div>

      <div className="review-workspace">
        <aside
          id="review-panel-questions"
          className={`review-question-rail ${mobilePane === "questions" ? "review-mobile-active" : ""}`}
          aria-label={uiText("题目导航")}
        >
          <div className="review-rail-toolbar">
            <div className="grid grid-cols-2 rounded-lg bg-paper p-1">
              <button type="button" onClick={() => setFilter("all")} aria-pressed={filter === "all"} className={filter === "all" ? "active" : ""}>{uiText("全部")}</button>
              <button type="button" onClick={() => setFilter("issues")} aria-pressed={filter === "issues"} className={filter === "issues" ? "active" : ""}>{uiText("待处理")}</button>
            </div>
            <button type="button" onClick={addQuestion} className="review-add-button">{uiText("＋ 添加题目")}</button>
          </div>
          <div className="review-question-list">
            {chapters.length ? chapters.map((chapter) => (
              <div key={`${chapter.title}-${chapter.indexes[0]}`}>
                <div className="review-chapter-row"><span className="truncate">{chapter.title}</span><span>{chapter.indexes.length}</span></div>
                {chapter.indexes.map((index) => {
                  const question = questions[index];
                  const active = selectedIndex === index;
                  return (
                    <button key={index} type="button" onClick={() => selectQuestion(index)} aria-current={active ? "true" : undefined} className={`review-question-row ${active ? "active" : ""}`}>
                      <span className="w-5 shrink-0 text-center text-xs text-ink-faint">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-left">{question.stem.trim() || uiText("未填写题干")}</span>
                      {questionMeta[index]?.source === "ai" ? <span className="review-ai-badge">AI</span> : null}
                      <StatusIcon hasIssue={Boolean(issues[index])} />
                    </button>
                  );
                })}
              </div>
            )) : <div className="p-6 text-center text-xs leading-5 text-ink-faint">{uiText("没有待处理题目")}<br />{uiText("结构看起来很完整")}</div>}
          </div>
        </aside>

        <section
          id="review-panel-edit"
          className={`review-editor ${mobilePane === "edit" ? "review-mobile-active" : ""}`}
          aria-label={uiText("题目编辑器")}
        >
          {selectedQuestion ? (
            <>
              <div className="review-editor-header">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 id={`question-${selectedIndex + 1}-editor`} className="text-base font-semibold">{uiText("题目")}{selectedIndex + 1} / {questions.length}</h2>
                    {questionMeta[selectedIndex]?.source === "ai" ? <span className="review-ai-badge">{uiText("AI 生成")}</span> : null}
                    <StatusIcon hasIssue={Boolean(issues[selectedIndex])} />
                  </div>

                </div>
                <div className="review-editor-actions">
                  <button ref={previewTriggerRef} type="button" className="review-subtle-button" onClick={() => previewRef.current?.showModal()}>{uiText("预览")}</button>
                  <button aria-label={uiText("上一题")} type="button" onClick={() => selectQuestion(Math.max(0, selectedIndex - 1))} disabled={selectedIndex === 0} className="review-nav-button"><ChevronIcon direction="left" /> {uiText("上一题")}</button>
                  <button aria-label={uiText("下一题")} type="button" onClick={() => selectQuestion(Math.min(questions.length - 1, selectedIndex + 1))} disabled={selectedIndex === questions.length - 1} className="review-nav-button">{uiText("下一题")}<ChevronIcon direction="right" /></button>
                </div>
              </div>
              <QuestionEditCard q={selectedQuestion} index={selectedIndex} issue={issues[selectedIndex]} onPatch={patchQ} onDelete={deleteQ} />
            </>
          ) : <div className="flex min-h-96 items-center justify-center text-sm text-ink-faint">{uiText("暂无题目，请先添加一道题")}</div>}
        </section>

      </div>
      <dialog ref={previewRef} className="review-preview-drawer" aria-labelledby="preview-title" onCancel={(event) => { event.preventDefault(); closePreview(); }} onClose={() => previewTriggerRef.current?.focus()}>
        <div className="review-drawer-toolbar"><button type="button" className="review-subtle-button" onClick={closePreview} autoFocus>{uiText("关闭预览")}</button></div>
        {selectedQuestion ? <QuestionPreview q={selectedQuestion} index={selectedIndex} /> : null}
      </dialog>
      {deletedQuestion ? <div className="review-statusbar" role="status">
        <span>{uiText("已删除第")}{deletedQuestion.index + 1} {uiText("题")}<button type="button" onClick={undoDelete} className="ml-2 font-semibold text-pine underline decoration-dotted underline-offset-4">{uiText("撤销")}</button></span>
      </div> : null}
    </div>
  );
}
