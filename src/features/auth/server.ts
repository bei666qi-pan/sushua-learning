import nodemailer from "nodemailer";
import { Pool } from "pg";
import { createOTPEmailDelivery } from "./email";
import { createAuthRuntime } from "./runtime";
import { readAuthServerConfig } from "./server-config";
import { ses } from "tencentcloud-sdk-nodejs-ses";
import { createTencentOTPDelivery } from "./tencent-email";
import { nativeAppleChallengeServer } from "./apple-challenge-server";
import { capacityControl } from "@/features/capacity/server";

type AuthServer = ReturnType<typeof createAuthRuntime>;
const globalAuth = globalThis as typeof globalThis & { __sushuaAuth?: AuthServer };

export function getAuthServer(): AuthServer {
  if (globalAuth.__sushuaAuth) return globalAuth.__sushuaAuth;
  const config = readAuthServerConfig();
  const pool = new Pool({ connectionString: config.databaseURL, max: 10 });
  const tencent = config.tencentSES;
  const client = tencent ? new ses.v20201002.Client({ credential: { secretId: tencent.secretId, secretKey: tencent.secretKey }, region: tencent.region }) : undefined;
  const delivery = tencent && client && config.emailFrom
    ? createTencentOTPDelivery({ from: config.emailFrom, templateId: tencent.templateId, send: request => client.SendEmail(request) })
    : config.smtpURL && config.emailFrom
    ? createOTPEmailDelivery({ from: config.emailFrom, transport: nodemailer.createTransport({ url: config.smtpURL, pool: true, maxConnections: 3 }) })
    : async () => { throw new Error("email_login_unavailable"); };
  const auth = createAuthRuntime({
    pool,
    baseURL: config.baseURL,
    secret: config.secret,
    sendVerificationOTP: delivery,
    apple: config.apple,
    qq: config.qqAppId ? { appId: config.qqAppId } : undefined,
    qqAllow: config.qqAppId ? async () => (await capacityControl()).allow('qq-native-login', 300, 60000) : undefined,
    appleGuard: config.apple ? nativeAppleChallengeServer() : undefined,
  });
  globalAuth.__sushuaAuth = auth;
  return auth;
}
