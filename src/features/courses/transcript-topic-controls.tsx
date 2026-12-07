"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ToggleGroup } from "radix-ui";
import { MoreHorizontal, SlidersHorizontal, Undo2 } from "lucide-react";
import { useUiText } from "@/i18n/text";
import { useResumableRead } from "@/hooks/use-resumable-read";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AiActivity } from "@/components/ui/ai-activity";
import { EnergyRecoveryLink } from "@/features/energy/client";
import { courseRequest } from "./client";
import {
  ClassroomTranscript,
  type ClassroomTranscriptLine,
  type ClassroomTranscriptOrganization,
} from "./classroom-live-text";
import {
  transcriptParagraphs,
  type TranscriptGroup,
  type TranscriptTopic,
} from "./live-topic-model";
import { timeLabel } from "./progressive-model";
import type {
  TopicEdit,
  TopicPolicy,
  TranscriptTopicView,
} from "./transcript-topic-model";

type PendingEdit = { id: string; body: TopicEdit & { revision: number } };
type Receipt = TranscriptTopicView & {
  learnerId: string;
  confirmedMutationId?: string;
};
const paces = [
  ["coarse", "更连贯"],
  ["balanced", "标准"],
  ["fine", "更细"],
] as const;

function useTranscriptTopics(
  workspaceId: string,
  sessionId: string,
  learnerId: string,
  initial?: TranscriptTopicView,
) {
  const scope = `sushua.transcript-topics.v1:${typeof location === "undefined" ? "" : location.origin}:${learnerId}:${workspaceId}:${sessionId}`;
  const resource = `sessions/${sessionId}/transcript-topics`;
  const [stored, setStored] = useState<{
    scope: string;
    value: TranscriptTopicView;
  }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [pending, setPending] = useState<PendingEdit>();
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const lock = useRef(false),
    pendingRef = useRef<PendingEdit | undefined>(undefined);
  const accept = useCallback(
    (value: TranscriptTopicView & { confirmedMutationId?: string }) => {
      if (
        value.confirmedMutationId &&
        value.confirmedMutationId === pendingRef.current?.id
      ) {
        try {
          localStorage.removeItem(scope);
          pendingRef.current = undefined;
          setPending(undefined);
          setError("");
        } catch {
          /* Keep the recoverable request if local storage is unavailable. */
        }
      }
      setStored((previous) =>
        previous?.scope === scope && previous.value.version > value.version
          ? previous
          : { scope, value },
      );
    },
    [scope],
  );
  useEffect(() => {
    if (initial) accept(initial);
  }, [initial, accept]);
  const read = useCallback(
    async (signal: AbortSignal) => {
      const value = await courseRequest<Receipt>(
        workspaceId,
        pendingRef.current
          ? `${resource}?mutationId=${encodeURIComponent(pendingRef.current.id)}`
          : resource,
        undefined,
        undefined,
        learnerId,
        signal,
      );
      if (value.learnerId !== learnerId) throw Error("learner_changed");
      return value;
    },
    [workspaceId, resource, learnerId],
  );
  const { refresh, reload, error: readError } = useResumableRead(read, accept);
  const value = stored?.scope === scope ? stored.value : initial;
  const processing =
    !!value?.regroup && ["queued", "running"].includes(value.regroup.state);
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => void refresh(), 2500);
    return () => clearInterval(timer);
  }, [processing, refresh]);
  useEffect(() => {
    setError("");
    setPending(undefined);
    pendingRef.current = undefined;
    try {
      const saved = JSON.parse(
        localStorage.getItem(scope) ?? "null",
      ) as PendingEdit | null;
      if (saved?.id && saved.body) {
        pendingRef.current = saved;
        setPending(saved);
        void reload();
      }
    } catch {
      setError("浏览器无法读取上次调整，请稍后重试。");
    }
  }, [scope, reload]);
  async function submit(edit?: TopicEdit) {
    if (lock.current || !value) return false;
    const request =
      pendingRef.current ??
      (edit
        ? {
            id: crypto.randomUUID(),
            body: { ...edit, revision: value.revision },
          }
        : undefined);
    if (!request) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      try {
        localStorage.setItem(scope, JSON.stringify(request));
      } catch {
        throw Error("浏览器无法保存调整，请检查本机存储后重试。");
      }
      pendingRef.current = request;
      setPending(request);
      const result = await courseRequest<Receipt>(
        workspaceId,
        resource,
        request.body,
        request.id,
        learnerId,
      );
      if (activeScope.current !== scope) return false;
      if (result.learnerId !== learnerId) throw Error("learner_changed");
      accept(result);
      localStorage.removeItem(scope);
      pendingRef.current = undefined;
      setPending(undefined);
      return true;
    } catch (cause) {
      if (activeScope.current !== scope) return false;
      const failure = cause as { status?: number; message?: string };
      if (failure.status && failure.status >= 400 && failure.status < 500) {
        localStorage.removeItem(scope);
        pendingRef.current = undefined;
        setPending(undefined);
        void reload();
      } else if (pendingRef.current?.id === request.id) {
        try {
          const receipt = await courseRequest<Receipt>(
            workspaceId,
            `${resource}?mutationId=${encodeURIComponent(request.id)}`,
            undefined,
            undefined,
            learnerId,
          );
          if (activeScope.current !== scope) return false;
          if (
            receipt.learnerId === learnerId &&
            receipt.confirmedMutationId === request.id
          ) {
            accept(receipt);
            if (!pendingRef.current) return true;
          }
        } catch {
          /* An unknown write remains recoverable with its original request. */
        }
      }
      setError(failure.message ?? "暂时无法保存分节调整，请重试。");
      return false;
    } finally {
      lock.current = false;
      if (activeScope.current === scope) setBusy(false);
    }
  }
  return {
    value,
    busy,
    pending,
    error: error || readError,
    submit,
    reload,
  };
}

export function ManagedClassroomTranscript({
  workspaceId,
  sessionId,
  learnerId,
  initial,
  topics = [],
  ...props
}: {
  workspaceId: string;
  sessionId: string;
  learnerId: string;
  initial?: TranscriptTopicView;
  topics?: TranscriptTopic[];
  lines: ClassroomTranscriptLine[];
  enabled: boolean;
  paused?: boolean;
  showStatus?: boolean;
  failed?: boolean;
  selecting?: boolean;
  organization?: ClassroomTranscriptOrganization;
}) {
  const uiText = useUiText();
  const control = useTranscriptTopics(
    workspaceId,
    sessionId,
    learnerId,
    initial,
  );
  const [settingsOpen, setSettingsOpen] = useState(false),
    [policy, setPolicy] = useState<TopicPolicy>({
      pace: "coarse",
      guidance: "",
    }),
    [regroup, setRegroup] = useState(false);
  const [editing, setEditing] = useState<{
    kind: "rename" | "split";
    group: TranscriptGroup<ClassroomTranscriptLine>;
  }>();
  const [title, setTitle] = useState(""),
    [splitAt, setSplitAt] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const view = control.value,
    disabled = control.busy || !!control.pending || !view;
  const hasSpeech = props.lines.some(
    (line) => line.state === "ready" && line.text.trim(),
  );
  const readyLines =
    editing?.group.lines.filter((line) => line.state === "ready") ?? [];
  const paragraphs = transcriptParagraphs(readyLines).filter(
    (lines) => lines[0].startMs > (editing?.group.startMs ?? 0),
  );
  const splitChoices = paragraphs.length
    ? paragraphs
    : readyLines.slice(1).map((line) => [line]);
  function openSettings() {
    if (view) setPolicy({ ...view.policy });
    setRegroup(false);
    setSettingsOpen(true);
  }
  function editGroup(
    kind: "rename" | "split",
    group: TranscriptGroup<ClassroomTranscriptLine>,
  ) {
    setTitle(group.title);
    setSplitAt("");
    setEditing({ kind, group });
  }
  const controls = (
    <>
      {view?.regroup && ["queued", "running"].includes(view.regroup.state) && (
        <AiActivity variant="compact" label={uiText("正在调整分节…")} />
      )}
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        disabled={!view || control.busy}
        onClick={openSettings}
      >
        <SlidersHorizontal />
        {uiText("分节方式")}
      </Button>
    </>
  );
  const sectionActions = (group: TranscriptGroup<ClassroomTranscriptLine>) => {
    const index =
      view?.topics.findIndex((topic) => topic.id === group.id) ?? -1;
    if (index < 0) return null;
    return (
      <ActionMenu
        trigger={
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            aria-label={uiText("调整此小节")}
          >
            <MoreHorizontal />
          </Button>
        }
      >
        <ActionMenuItem onSelect={() => editGroup("rename", group)}>
          {uiText("重命名")}
        </ActionMenuItem>
        {index > 0 && (
          <ActionMenuItem
            onSelect={() =>
              void control.submit({ action: "merge", topicId: group.id })
            }
          >
            {uiText("并入上一节")}
          </ActionMenuItem>
        )}
        {group.lines.filter((line) => line.state === "ready").length > 1 && (
          <ActionMenuItem onSelect={() => editGroup("split", group)}>
            {uiText("调整分界")}
          </ActionMenuItem>
        )}
      </ActionMenu>
    );
  };
  return (
    <>
      <ClassroomTranscript
        {...props}
        topics={view?.topics ?? topics}
        controls={controls}
        sectionActions={sectionActions}
        managing={settingsOpen || !!editing}
        manualRevision={view?.structureRevision}
      />
      {control.error && (
        <p className="classroom-transcript-notice" role="alert">
          {uiText.error(control.error)}
          {!control.pending && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void control.reload()}
            >
              {uiText("重试")}
            </Button>
          )}
        </p>
      )}
      {control.pending && !control.busy && (
        <div className="classroom-topic-recovery" role="status">
          <span>{uiText("上次调整待确认")}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void control.submit()}
          >
            {uiText("重试上次调整")}
          </Button>
        </div>
      )}
      {view?.regroup?.state === "failed" && (
        <div className="classroom-topic-recovery" role="status">
          <span>{uiText("分节尚未调整完成，已有内容仍可阅读。")}</span>
          {view.regroup.error?.startsWith("energy_") && (
            <EnergyRecoveryLink
              compact
              code="energy_insufficient"
              work={{ source: "work", id: view.regroup.id }}
            />
          )}
        </div>
      )}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent
          className="classroom-topic-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{uiText("分节方式")}</DialogTitle>
            <DialogDescription className="sr-only">
              {uiText("设置当前课堂的分节节奏和偏好。")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void control
                .submit({ action: "policy", policy, regroup })
                .then((ok) => {
                  if (ok) setSettingsOpen(false);
                });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel>{uiText("分节节奏")}</FieldLabel>
                <ToggleGroup.Root
                  className="classroom-topic-paces"
                  type="single"
                  value={policy.pace}
                  onValueChange={(value) => {
                    if (value)
                      setPolicy((previous) => ({
                        ...previous,
                        pace: value as TopicPolicy["pace"],
                      }));
                  }}
                  disabled={disabled}
                  aria-label={uiText("分节节奏")}
                >
                  {paces.map(([value, label]) => (
                    <ToggleGroup.Item key={value} value={value}>
                      {uiText(label)}
                    </ToggleGroup.Item>
                  ))}
                </ToggleGroup.Root>
              </Field>
              <Field>
                <FieldLabel htmlFor="classroom-topic-guidance">
                  {uiText("整理偏好（选填）")}
                </FieldLabel>
                <Textarea
                  id="classroom-topic-guidance"
                  rows={3}
                  maxLength={500}
                  disabled={disabled}
                  value={policy.guidance}
                  placeholder={uiText("按老师的大主题分，例题跟着知识点")}
                  onChange={(event) =>
                    setPolicy((previous) => ({
                      ...previous,
                      guidance: event.target.value,
                    }))
                  }
                />
              </Field>
              {hasSpeech && (
                <label className="classroom-topic-existing">
                  <input
                    type="checkbox"
                    checked={regroup}
                    disabled={disabled}
                    onChange={(event) => setRegroup(event.target.checked)}
                  />
                  {uiText("同时整理已有内容")}
                </label>
              )}
            </FieldGroup>
            {control.error && (
              <p className="classroom-transcript-notice" role="alert">
                {uiText.error(control.error)}
              </p>
            )}
            {control.pending && !control.busy && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void control.submit().then((ok) => {
                    if (ok) setSettingsOpen(false);
                  })
                }
              >
                {uiText("重试上次调整")}
              </Button>
            )}
            <div className="classroom-topic-dialog-actions">
              {view?.canUndo && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void control.submit({ action: "undo" }).then((ok) => {
                      if (ok) setSettingsOpen(false);
                    })
                  }
                >
                  <Undo2 />
                  {uiText("撤销上次调整")}
                </Button>
              )}
              <Button type="submit" disabled={disabled}>
                {control.busy ? uiText("正在保存…") : uiText("保存")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      >
        <DialogContent className="classroom-topic-dialog">
          <DialogHeader>
            <DialogTitle>
              {editing?.kind === "split"
                ? uiText("调整分界")
                : uiText("重命名")}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {uiText("调整当前小节，保留原始转写和时间。")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!editing) return;
              const edit: TopicEdit =
                editing.kind === "rename"
                  ? { action: "rename", topicId: editing.group.id, title }
                  : {
                      action: "split",
                      topicId: editing.group.id,
                      title,
                      startMs: Number(splitAt),
                    };
              void control.submit(edit).then((ok) => {
                if (ok) setEditing(undefined);
              });
            }}
          >
            <FieldGroup>
              {editing?.kind === "split" && (
                <Field>
                  <FieldLabel htmlFor="classroom-topic-boundary">
                    {uiText("从这一段开始新小节")}
                  </FieldLabel>
                  <Select
                    value={splitAt}
                    onValueChange={setSplitAt}
                    disabled={disabled}
                  >
                    <SelectTrigger id="classroom-topic-boundary">
                      <SelectValue placeholder={uiText("选择分界位置")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {splitChoices.map((lines) => (
                          <SelectItem
                            key={lines[0].startMs}
                            value={String(lines[0].startMs)}
                          >
                            {timeLabel(lines[0].startMs)} ·{" "}
                            {lines
                              .map((line) => line.text)
                              .join(" ")
                              .slice(0, 60)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="classroom-topic-title">
                  {uiText("小节名称")}
                </FieldLabel>
                <Input
                  id="classroom-topic-title"
                  value={title}
                  maxLength={48}
                  disabled={disabled}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </Field>
            </FieldGroup>
            {control.error && (
              <p className="classroom-transcript-notice" role="alert">
                {uiText.error(control.error)}
              </p>
            )}
            {control.pending && !control.busy && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void control.submit().then((ok) => {
                    if (ok) setEditing(undefined);
                  })
                }
              >
                {uiText("重试上次调整")}
              </Button>
            )}
            <div className="classroom-topic-dialog-actions">
              <Button
                type="submit"
                disabled={
                  disabled ||
                  !title.trim() ||
                  (editing?.kind === "split" && !splitAt)
                }
              >
                {control.busy ? uiText("正在保存…") : uiText("保存")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
