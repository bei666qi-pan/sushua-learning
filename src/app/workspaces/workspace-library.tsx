"use client";
import {useUiText} from '@/i18n/text';


import Link from "next/link";
import React, { useCallback, useRef, useState } from "react";
import {WorkspaceApiError} from "@/features/workspace/client";
import {studyClient,useStudyLibrary} from '@/features/workspace/use-study-library';
import { claimReturnPath } from "@/features/workspace/navigation";

import {LibraryList} from '@/features/workspace/library-list';
import {PageHeading} from '@/components/study/primitives';
import {Icon} from '@/components/study/icon';

export function WorkspaceLibrary({ pendingClaimId, claimEnabled=true, practiceEnabled = false, wrongEnabled = false, reviewsEnabled = false, decksEnabled = false, uploadsEnabled = false }: { pendingClaimId?: string; claimEnabled?:boolean; practiceEnabled?: boolean; generationEnabled?: boolean; wrongEnabled?: boolean; reviewsEnabled?: boolean; decksEnabled?: boolean; uploadsEnabled?: boolean }) {
 const uiText = useUiText();

  const {items, loading, error: libraryError, reload, identityKind, learnerId} = useStudyLibrary(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [claimingId, setClaimingId] = useState<string>();
  const claimKeys = useRef(new Map<string, string>());

  const load = useCallback(() => {
    setError("");
    reload();
  }, [reload]);

  async function claim(workspaceId: string) {
    setClaimingId(workspaceId);
    setError("");
    setNotice("");
    const key = claimKeys.current.get(workspaceId) ?? crypto.randomUUID();
    claimKeys.current.set(workspaceId, key);
    try {
      const result = await studyClient.claim(workspaceId, key);
      claimKeys.current.delete(workspaceId);
      setNotice(result.status === "already_claimed" ? "这份资料已经属于当前账号。" : "资料已保存到当前账号。");
      if (pendingClaimId === workspaceId) window.history.replaceState(null, "", "/workspaces");
      await load();
    } catch (caught) {
      if (caught instanceof WorkspaceApiError && caught.code === "authentication_required") {
        window.location.assign(`/login?next=${encodeURIComponent(claimReturnPath(workspaceId))}`);
        return;
      }
      setError(messageFor(caught));
    } finally {
      setClaimingId(undefined);
    }
  }

  return (
    <main className="study-shell library-page">
      <PageHeading title={uiText("学习记录")}/>
      {!loading && !libraryError && learnerId && identityKind === 'guest' && <aside className="library-notice" aria-label={uiText("游客资料保存提示")}><p>{claimEnabled?uiText("游客资料停止使用 7 天后清理，登录可长期保存。"):uiText("当前浏览器可继续学习；游客资料停止使用 7 天后清理。")}</p>{claimEnabled&&<Link href="/login?next=/workspaces" className="study-text-link">{uiText("登录保存")}<Icon name="arrow"/></Link>}</aside>}
      {claimEnabled && pendingClaimId && (
        <section className="mt-7 flex flex-col gap-3 rounded-2xl border border-pine/25 bg-pine-soft px-4 py-4 sm:flex-row sm:items-center sm:justify-between" aria-labelledby="pending-claim-title">
          <div>
            <h2 id="pending-claim-title" className="font-medium text-pine-deep">{uiText("登录完成，继续认领游客资料")}</h2>
            <p className="mt-1 text-sm text-ink-soft">{uiText("将游客资料保存到当前账号。")}</p>
          </div>
          <button
            type="button"
            onClick={() => void claim(pendingClaimId)}
            disabled={claimingId === pendingClaimId}
            className="min-h-11 shrink-0 rounded-xl bg-pine px-5 py-2.5 text-sm font-medium text-white transition hover:bg-pine-deep disabled:cursor-wait disabled:opacity-60"
          >
            {claimingId === pendingClaimId ? uiText("正在认领…") : uiText("完成认领")}
          </button>
        </section>
      )}
      {(error || libraryError) && (
        <div role="alert" className="mt-7 flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between">
          <span>{error || libraryError}</span>
          <button type="button" onClick={() => void load()} className="min-h-10 shrink-0 rounded-lg border border-red-300 px-3 py-2 font-medium hover:bg-red-100">{uiText("重新读取")}</button>
        </div>
      )}
      {notice && <p role="status" className="mt-7 rounded-xl border border-pine/20 bg-pine-soft px-4 py-3 text-sm text-pine-deep">{notice}</p>}

      {loading?<p role="status" className="library-loading">{uiText("正在读取学习记录…")}</p>:<LibraryList workspaces={items} capabilities={{library:true,uploads:uploadsEnabled,practice:practiceEnabled,wrong:wrongEnabled,reviews:reviewsEnabled,cards:decksEnabled,generation:false}} onClaim={claimEnabled?(id)=>void claim(id):undefined} claimingId={claimingId}/>}
    </main>
  );
}

export function WorkspacePracticeLink({ workspaceId, enabled = false }: { workspaceId: string; enabled?: boolean }) {
 const uiText = useUiText();

  if (!enabled) return null;
  return <Link href={`/practice/${encodeURIComponent(workspaceId)}`} className="mr-4 mt-4 inline-flex min-h-11 items-center rounded-lg bg-pine px-4 text-sm font-medium text-white hover:bg-pine-deep">{uiText("进入练习")}</Link>;
}

export function WorkspaceWrongLink({ workspaceId, enabled = false }: { workspaceId: string; enabled?: boolean }) {
 const uiText = useUiText();

  if (!enabled) return null;
  return <Link href={`/wrong-questions/${encodeURIComponent(workspaceId)}`} className="mr-4 mt-4 inline-flex min-h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-pine hover:bg-pine-soft">{uiText("查看错题")}</Link>;
}

export function WorkspaceReviewLink({ workspaceId, enabled = false }: { workspaceId: string; enabled?: boolean }) {
 const uiText = useUiText();

  if (!enabled) return null;
  return <Link href={`/reviews/${encodeURIComponent(workspaceId)}`} className="mr-4 mt-4 inline-flex min-h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-pine hover:bg-pine-soft">{uiText("闪卡复习")}</Link>;
}
export function WorkspaceDeckLink({ workspaceId, enabled = false }: { workspaceId: string; enabled?: boolean }) {
 const uiText = useUiText();

  if (!enabled) return null;
  return <Link href={`/flashcards/${encodeURIComponent(workspaceId)}`} className="mr-4 mt-4 inline-flex min-h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-pine hover:bg-pine-soft">{uiText("卡组管理")}</Link>;
}

function messageFor(caught: unknown) {
  return caught instanceof Error ? caught.message : "请求失败，请稍后重试";
}
