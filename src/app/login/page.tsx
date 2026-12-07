
import {getUiText} from '@/i18n/server';
import { headers } from "next/headers";
import { getAuthServer } from "@/features/auth/server";
import { notFound } from "next/navigation";
import { LoginForm } from "./login-form";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { safeReturnPath } from "@/features/auth/return-path";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string;mode?:string }> }) {
 const uiText = await getUiText();

  if (!isFeatureEnabled("guest_claim")) notFound();
  const params=await searchParams;const returnPath = safeReturnPath(params.next);
  const requestHeaders = await headers();
  const session = await getAuthServer().api.getSession({ headers: requestHeaders });
  return (
    <main className="mx-auto flex min-h-[60dvh] w-full max-w-md items-center px-4 py-12">
      <section className="w-full rounded-xl border border-line bg-card p-6 sm:p-8" aria-labelledby="login-title">

        <h1 id="login-title" className="mt-4 font-display text-3xl font-bold">{session ? uiText("我的账号") : uiText("登录速刷")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          {uiText("使用自己创建的账号和密码，无需邮箱或手机号。登录后可认领游客资料，在不同设备继续学习。")}</p>
        <LoginForm initialMode={params.mode==='register'?'register':'login'} userName={session?.user.name || session?.user.email} returnPath={returnPath} emailEnabled={Boolean(process.env.SMTP_URL && process.env.AUTH_EMAIL_FROM)} />
        <p className="mt-5 text-center text-xs leading-relaxed text-ink-faint">{uiText("游客资料停止使用 7 天后清理，登录认领后按你的删除设置处理。")}</p>
      </section>
    </main>
  );
}
