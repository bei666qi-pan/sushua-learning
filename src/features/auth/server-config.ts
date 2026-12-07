type AuthEnvironment = Readonly<Record<string, string | undefined>>;

const REQUIRED_KEYS = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
] as const;

export function readAuthServerConfig(environment: AuthEnvironment = process.env) {
  for (const key of REQUIRED_KEYS) {
    if (!environment[key]?.trim()) throw new Error(`missing_auth_config:${key}`);
  }
  const secret = environment.BETTER_AUTH_SECRET!;
  if (secret.length < 32) throw new Error("invalid_auth_secret");

  const baseURL = parseURL(environment.BETTER_AUTH_URL!, ["http:", "https:"], "invalid_auth_url");
  const smtpURL = environment.SMTP_URL?.trim()
    ? parseURL(environment.SMTP_URL, ["smtp:", "smtps:"], "invalid_smtp_url").toString()
    : undefined;
  const provider = environment.AUTH_EMAIL_PROVIDER?.trim() || "smtp";
  if (!["smtp", "tencent"].includes(provider)) throw new Error("invalid_auth_email_provider");
  if ((smtpURL || provider === "tencent") && !environment.AUTH_EMAIL_FROM?.trim()) throw new Error("missing_auth_config:AUTH_EMAIL_FROM");
  let tencentSES: { secretId: string; secretKey: string; region: string; templateId: number } | undefined;
  if (provider === "tencent") {
    for (const key of ["TENCENT_SES_SECRET_ID", "TENCENT_SES_SECRET_KEY", "TENCENT_SES_REGION", "TENCENT_SES_TEMPLATE_ID"] as const) {
      if (!environment[key]?.trim()) throw new Error(`missing_auth_config:${key}`);
    }
    const value = environment.TENCENT_SES_TEMPLATE_ID!;
    const templateId = Number(value);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(templateId)) throw new Error("invalid_tencent_ses_template");
    tencentSES = { secretId: environment.TENCENT_SES_SECRET_ID!, secretKey: environment.TENCENT_SES_SECRET_KEY!,
      region: environment.TENCENT_SES_REGION!, templateId };
  }
  const appleEnabled = environment.AUTH_APPLE_IOS_ENABLED === "true";
  let apple: { clientId: string; clientSecret: string } | undefined;
  if (appleEnabled) {
    for (const key of ["APPLE_IOS_BUNDLE_ID", "APPLE_CLIENT_SECRET"] as const) {
      if (!environment[key]?.trim()) throw new Error(`missing_auth_config:${key}`);
    }
    if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(environment.APPLE_IOS_BUNDLE_ID!)) throw new Error("invalid_apple_bundle_id");
    apple = { clientId: environment.APPLE_IOS_BUNDLE_ID!, clientSecret: environment.APPLE_CLIENT_SECRET! };
  }
  let qqAppId: string | undefined;
  if (environment.AUTH_QQ_IOS_ENABLED === "true") {
    const id = environment.QQ_IOS_APP_ID?.trim();
    if (!id) throw new Error("missing_auth_config:QQ_IOS_APP_ID");
    if (!/^[0-9]{1,32}$/.test(id)) throw new Error("invalid_qq_app_id");
    qqAppId = id;
  }

  return {
    databaseURL: environment.DATABASE_URL!,
    secret,
    baseURL: baseURL.toString().replace(/\/$/, ""),
    smtpURL,
    emailFrom: environment.AUTH_EMAIL_FROM,
    tencentSES,
    apple,
    qqAppId,
  };
}

function parseURL(value: string, protocols: string[], errorCode: string) {
  try {
    const parsed = new URL(value);
    if (!protocols.includes(parsed.protocol)) throw new Error(errorCode);
    return parsed;
  } catch {
    throw new Error(errorCode);
  }
}
