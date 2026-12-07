import nodemailer from 'nodemailer';
import {ses} from 'tencentcloud-sdk-nodejs-ses';
import {getAuthServer} from './server';
import {readAuthServerConfig} from './server-config';
import {getAuthEnergyPool} from '@/features/energy/auth-effects';
import {capacityControl} from '@/features/capacity/server';
import {accountDeletionProofServer} from './account-deletion-proof-server';
import {guestMergeTestEnabled} from './guest-isolation';
import {createDeletionEmailHandler} from './account-deletion-email';
import {deletionEmailStore} from './account-deletion-email-store';

export async function accountDeletionEmailRoute(request: Request, action: 'send' | 'verify') {
  const enabled = guestMergeTestEnabled(request, process.env.APP_URL, process.env.ACCOUNT_DELETION_TEST === '1');
  if (!enabled) return Response.json({error: {code: 'not_found'}}, {status: 404, headers: {'cache-control': 'no-store'}});
  try {
    const config = readAuthServerConfig(), auth = getAuthServer(), pool = getAuthEnergyPool();
    const codes = deletionEmailStore(config.secret);
    return createDeletionEmailHandler({
      enabled,
      identity: async incoming => {
        const session = await auth.api.getSession({headers: incoming.headers});
        if (!session?.user || !session.session) return null;
        await pool.query('SELECT assert_user_access_v1($1)', [session.user.id]);
        return {userId: session.user.id, sessionId: session.session.id};
      },
      email: async userId => {
        const result = await pool.query<{email: string}>("SELECT email FROM users WHERE id=$1 AND email_verified AND email NOT LIKE '%@%.sushua.invalid'", [userId]);
        return result.rows[0]?.email ?? null;
      },
      allow: async (userId, action) => (await capacityControl()).allow(`account-deletion-email:${action}:${userId}`, action === 'send' ? 3 : 10, 15 * 60 * 1000),
      store: codes.store,
      consume: codes.consume,
      send: async (email, code) => {
        if (config.tencentSES && config.emailFrom) {
          const template = process.env.TENCENT_SES_DELETION_TEMPLATE_ID?.trim();
          if (!template || !/^[1-9]\d*$/.test(template) || !Number.isSafeInteger(Number(template))) throw Error('deletion_email_template_unavailable');
          const client = new ses.v20201002.Client({credential: {secretId: config.tencentSES.secretId, secretKey: config.tencentSES.secretKey}, region: config.tencentSES.region});
          await client.SendEmail({FromEmailAddress: config.emailFrom, Destination: [email], Subject: '速刷注销验证码', Template: {TemplateID: Number(template), TemplateData: JSON.stringify({code})}});
        } else if (config.smtpURL && config.emailFrom) {
          const transport = nodemailer.createTransport(config.smtpURL);
          try { await transport.sendMail({from: config.emailFrom, to: email, subject: '速刷注销验证码', text: `你的速刷注销验证码是 ${code}，5 分钟内有效。请勿转发。`}); }
          finally { transport.close(); }
        } else throw Error('deletion_email_unavailable');
      },
      issue: identity => accountDeletionProofServer().issue(identity),
    })(request, action);
  } catch {
    return Response.json({error: {code: 'verification_unavailable', message: '暂时无法验证邮箱，请稍后重试。'}}, {status: 503, headers: {'cache-control': 'no-store'}});
  }
}
