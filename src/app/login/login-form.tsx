"use client";
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';


import React, { FormEvent, useRef, useState } from "react";
import { EmailLoginForm } from "./email-login-form";

const inputClass = "w-full rounded-xl border border-line-strong bg-card px-4 py-3 outline-none transition focus:border-pine focus:ring-2 focus:ring-pine/15 disabled:bg-paper";
const buttonClass = "w-full rounded-xl bg-pine px-5 py-3 font-medium text-white transition hover:bg-pine-deep disabled:cursor-not-allowed disabled:opacity-50";

export function LoginForm({ returnPath = "/", emailEnabled = false, userName, initialMode='login' }: { returnPath?: string; emailEnabled?: boolean; userName?: string; initialMode?:'login'|'register' }) {
 const uiText = useUiText();

  const [mode, setMode] = useState<"login" | "register" | "email">(initialMode);
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);

  function switchMode(next: typeof mode) {
    setMode(next); setError(""); setPassword(""); setVisible(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !event.currentTarget.reportValidity()) return;
    busy.current = true;
    setPending(true); setError("");
    try {
      const response = await fetch(`/api/auth/${mode === "register" ? "sign-up" : "sign-in"}/account`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account: account.trim(), password }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.message || "暂时无法完成，请稍后重试");
      }
      window.location.replace(returnPath);
    } catch (caught) {
      setError(caught instanceof TypeError ? "网络连接失败，请检查网络后重试" : caught instanceof Error ? caught.message : "暂时无法完成，请稍后重试");
    } finally { busy.current = false; setPending(false); }
  }

  if (userName !== undefined) return <div className="mt-6 space-y-4">
    <p className="text-sm text-ink-soft">{uiText("当前账号：")}<strong className="text-ink">{userName}</strong></p>
    <a href={returnPath} className={`${buttonClass} block text-center`}>{uiText("继续学习")}</a>
    {error && <p role="alert" className="text-sm text-red-700">{uiText.error(error)}</p>}
    <button type="button" disabled={pending} className="w-full rounded-xl border border-line-strong px-5 py-3 text-sm text-ink-soft" onClick={async () => {
      if (busy.current) return;
      busy.current = true; setPending(true); setError("");
      try {
        const response = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        if (!response.ok) throw new Error("退出失败，请稍后重试");
        window.location.reload();
      } catch { setError("退出失败，请检查网络后重试"); }
      finally { busy.current = false; setPending(false); }
    }}>{pending ? uiText("处理中…") : uiText("退出登录")}</button>
  </div>;

  return <>
    <div className="mt-6 grid grid-cols-2 gap-2" aria-label={uiText("登录方式")}>
      <button type="button" disabled={pending} aria-pressed={mode === "login"} onClick={() => switchMode("login")} className={`rounded-lg px-4 py-3 text-sm font-medium ${mode === "login" ? "bg-pine/10 text-pine" : "text-ink-soft"}`}>{uiText("账号登录")}</button>
      <button type="button" disabled={pending} aria-pressed={mode === "register"} onClick={() => switchMode("register")} className={`rounded-lg px-4 py-3 text-sm font-medium ${mode === "register" ? "bg-pine/10 text-pine" : "text-ink-soft"}`}>{uiText("注册账号")}</button>
    </div>
    {mode === "email" ? <EmailLoginForm returnPath={returnPath} /> : <form onSubmit={submit} className="mt-5 space-y-5" aria-busy={pending}>
      <div>
        <label htmlFor="login-account" className="mb-2 block text-sm font-medium text-ink">{uiText("账号")}</label>
        <input id="login-account" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32} disabled={pending} value={account} onChange={event => setAccount(event.target.value)} className={inputClass} placeholder={mode === "register" ? uiText("给自己起一个账号") : uiText("输入你的账号")} aria-describedby="account-hint" />
        <p id="account-hint" className="mt-2 text-xs text-ink-soft">{uiText("3–32 位中文、字母、数字或下划线，字母不区分大小写。")}</p>
      </div>
      <div>
        <label htmlFor="login-password" className="mb-2 block text-sm font-medium text-ink">{uiText("密码")}</label>
        <div className="relative">
          <input id="login-password" name="password" type={visible ? "text" : "password"} autoComplete={mode === "register" ? "new-password" : "current-password"} required minLength={8} maxLength={128} disabled={pending} value={password} onChange={event => setPassword(event.target.value)} className={`${inputClass} pr-20`} placeholder={mode === "register" ? uiText("设置至少 8 位密码") : uiText("输入你的密码")} />
          <button type="button" disabled={pending} aria-label={visible ? uiText("隐藏密码") : uiText("显示密码")} aria-pressed={visible} onClick={() => setVisible(value => !value)} className="absolute inset-y-0 right-1 px-3 text-sm text-pine">{visible ? uiText("隐藏") : uiText("显示")}</button>
        </div>
      </div>
      {mode === "register" && <p className="text-xs leading-relaxed text-ink-soft">{uiText("无需邮箱或手机号。请保存好账号和密码，暂不支持找回密码。")}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{uiText.error(error)}</p>}
      <button type="submit" disabled={pending || !account.trim() || !password} className={buttonClass}>{pending ? uiText("处理中…") : mode === "register" ? uiText("注册并登录") : uiText("登录")}</button>
    </form>}
    {emailEnabled && <button type="button" disabled={pending} onClick={() => switchMode(mode === "email" ? "login" : "email")} className="mt-4 w-full py-3 text-center text-xs text-ink-soft hover:text-pine">{mode === "email" ? uiText("返回账号登录") : uiText("已有邮箱账号？使用验证码登录")}</button>}
  </>;
}
