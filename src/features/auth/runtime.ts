import {APIError} from 'better-auth/api';
import {energyInviterForSignup} from '@/features/energy/auth-effects';
import { drizzle } from "drizzle-orm/node-postgres";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Pool } from "pg";
import { postgresSchema } from "@/db/postgres/schema";
import { createAuthPolicy } from "./auth-policy";
import { withAccountCredentials } from "./account-handler";
import { withHashedSessionTokens } from "./session-token-adapter";
import { withNativeAppleChallenge } from "./apple-native-handler";
import type { createAppleChallengeGuard } from "./apple-challenge";
import { withNativeQQGuard } from "./qq-native-handler";
import { withNativeEmail } from "./native-email-handler";
import { createDeliveryReceipt } from "./delivery-receipt";

type AuthRuntimeInput = {
  pool: Pool;
  baseURL: string;
  secret: string;
  guestSecret?:string;
  apple?: { clientId: string; clientSecret: string };
  qq?: { appId: string; verify?: (token: string) => Promise<string> };
  qqAllow?: () => Promise<boolean>;
  appleGuard?: { guard: ReturnType<typeof createAppleChallengeGuard>; allow: () => Promise<boolean> };
  sendVerificationOTP: (data: {
    email: string;
    otp: string;
    type: "sign-in" | "email-verification" | "forget-password" | "change-email";
  }) => Promise<void>;
};

export function createAuthRuntime(input: AuthRuntimeInput) {
  if (input.apple && !input.appleGuard) throw new Error('apple_challenge_required');
  if (input.qq && !input.qqAllow) throw new Error('qq_rate_limit_required');
  const database = drizzle(input.pool, { schema: postgresSchema });
  const adapter = withHashedSessionTokens(drizzleAdapter(database, {
    provider: "pg",
    schema: postgresSchema,
  }));
  const delivery = createDeliveryReceipt(input.sendVerificationOTP);

  const auth = betterAuth(createAuthPolicy({
    baseURL: input.baseURL,
    secret: input.secret,
    database: adapter,
    sendVerificationOTP: delivery.deliver,
    apple: input.apple,
    qq: input.qq,
    beforeUserCreated:headers=>energyInviterForSignup(input.pool,input.secret,headers,input.guestSecret??process.env.GUEST_SESSION_SECRET),
    beforeSession:async(userId)=>{try{await input.pool.query('SELECT assert_user_access_v1($1)',[userId]);}catch(error){if(error instanceof Error&&error.message==='account_banned')throw new APIError('FORBIDDEN',{code:'account_banned',message:'此账号已被停用，请联系管理员。'});throw error;}},
  }));
  const options = input.apple && input.appleGuard ? { baseURL: input.baseURL, ...input.appleGuard } : undefined;
  return { ...auth, handler: delivery.handle(withNativeEmail(withAccountCredentials(withNativeQQGuard(withNativeAppleChallenge(auth.handler, options), input.baseURL, input.qq ? input.qqAllow : undefined)))) };
}
