import type { BetterAuthOptions } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { v7 as uuidv7 } from "uuid";
import { createHash } from "node:crypto";
import { qqProvider } from "./qq-provider";

type EmailOTPDelivery = (data: {
  email: string;
  otp: string;
  type: "sign-in" | "email-verification" | "forget-password" | "change-email";
}) => Promise<void>;

type AuthPolicyInput = {
  baseURL: string;
  secret: string;
  database: NonNullable<BetterAuthOptions["database"]>;
  sendVerificationOTP: EmailOTPDelivery;
  apple?: { clientId: string; clientSecret: string };
  qq?: { appId: string; verify?: (token: string) => Promise<string> };
  beforeUserCreated?:(headers?:Headers)=>Promise<{energyInviterId?:string;energyGuestId?:string;energyGuestProof?:string}>;
  beforeSession?:(userId:string)=>Promise<void>;
};

export const DISABLED_AUTH_PATHS = [
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/change-password",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
] as const;

export function createAuthPolicy(input: AuthPolicyInput) {
  return {
    appName: "速刷",
    databaseHooks: {
      user: {create: {before: async(user,context)=>({data:{...user,...await input.beforeUserCreated?.(context?.headers??context?.request?.headers)}})}},
      session: {create: {before: async(session)=>{await input.beforeSession?.(session.userId);}}},
    },
    baseURL: input.baseURL,
    secret: input.secret,
    database: input.database,
    emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128, requireEmailVerification: false },
    socialProviders: input.apple ? { apple: { ...input.apple, appBundleIdentifier: input.apple.clientId,
      mapProfileToUser: profile => ({
        email: `${createHash('sha256').update(profile.sub).digest('hex')}@apple.sushua.invalid`,
        emailVerified: false,
      }),
    } } : {},
    plugins: [
      emailOTP({
        sendVerificationOTP: input.sendVerificationOTP,
        storeOTP: "hashed",
        expiresIn: 5 * 60,
        allowedAttempts: 3,
        rateLimit: { window: 60, max: 3 },
        resendStrategy: "rotate",
        changeEmail: { enabled: false },
      }),
      ...(input.qq ? [qqProvider(input.qq.appId, input.qq.verify)] : []),
    ],
    user: { modelName: "users", additionalFields:{energyInviterId:{type:"string",required:false,input:false,returned:false},energyGuestId:{type:"string",required:false,input:false,returned:false},energyGuestProof:{type:"string",required:false,input:false,returned:false}} },
    session: { modelName: "authSessions" },
    account: {
      modelName: "authAccounts",
      encryptOAuthTokens: true,
      accountLinking: input.apple || input.qq
        ? { enabled: true, disableImplicitLinking: true, allowDifferentEmails: true, trustedProviders: ['apple', 'qq'] }
        : { enabled: false },
    },
    verification: { modelName: "authVerifications" },
    disabledPaths: [...DISABLED_AUTH_PATHS],
    advanced: {
      cookiePrefix: "sushua",
      database: {
        generateId: (context) => {
          void context;
          return uuidv7();
        },
      },
    },
  } satisfies BetterAuthOptions;
}
