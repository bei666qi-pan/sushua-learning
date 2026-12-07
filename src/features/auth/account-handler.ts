import { createHash } from "node:crypto";

const ACCOUNT_DOMAIN = "accounts.sushua.invalid";
const INTERNAL_DOMAINS = [ACCOUNT_DOMAIN, "apple.sushua.invalid", "qq.sushua.invalid"];
const ACCOUNT_PATTERN = /^[\p{Script=Han}A-Za-z0-9_]{3,32}$/u;

/** Adapt account credentials to Better Auth without asking for a contact address.
 * The reserved .invalid namespace is never eligible for email authentication.
 */
export function withAccountCredentials(handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/auth/, "").replace(/\/+$/, "");
    if (path === "/sign-up/email" || path === "/sign-in/email") {
      return Response.json({ message: "请使用账号密码入口" }, { status: 404 });
    }
    const signup = path === "/sign-up/account";
    const signin = path === "/sign-in/account";
    if (!signup && !signin) {
      if (request.method === "POST" && path.includes("email")) {
        const body = await request.clone().json().catch(() => null);
        if (typeof body?.email === "string" && INTERNAL_DOMAINS.some(domain => body.email.trim().toLowerCase().endsWith(`@${domain}`))) {
          return Response.json({ message: "该账号请使用密码登录" }, { status: 400 });
        }
      }
      return handler(request);
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const body = await request.json().catch(() => null);
    const account = typeof body?.account === "string" ? body.account.trim() : "";
    if (!ACCOUNT_PATTERN.test(account)) {
      return Response.json({ message: "账号需为 3–32 位中文、字母、数字或下划线" }, { status: 400 });
    }
    const password = body?.password;
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      return Response.json({ message: "密码需为 8–128 位" }, { status: 400 });
    }
    const email = `${createHash("sha256").update(account.toLowerCase()).digest("hex")}@${ACCOUNT_DOMAIN}`;
    url.pathname = `/api/auth/${signup ? "sign-up" : "sign-in"}/email`;
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const response = await handler(new Request(url, {
      method: "POST", headers,
      body: JSON.stringify({ email, password, ...(signup ? { name: account } : {}) }),
    }));
    if (response.ok) return response;
    const failure=await response.clone().json().catch(()=>null);
    if(failure?.code==='account_banned')return Response.json({message:'此账号已被停用，请联系管理员。',code:'account_banned'},{status:403,headers:response.headers});
    const message = response.status === 429 ? "尝试次数过多，请稍后再试"
      : response.status === 401 ? "账号或密码不正确"
      : signup && response.status === 422 ? "该账号已被注册，请换一个或直接登录"
      : response.status === 403 ? "无法验证请求来源，请刷新页面后重试"
      : "暂时无法完成，请稍后重试";
    const errorHeaders = new Headers(response.headers);
    errorHeaders.delete("content-length");
    return Response.json({ message }, { status: response.status, headers: errorHeaders });
  };
}
