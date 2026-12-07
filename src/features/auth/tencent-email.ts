type OTPMessage = { email: string; otp: string; type: string };
type SendRequest = { FromEmailAddress: string; Destination: string[]; Subject: string;
  Template: { TemplateID: number; TemplateData: string } };

/** Tencent requires a separately approved template with a single `code` variable. */
export function createTencentOTPDelivery(input: { from: string; templateId: number;
  send: (request: SendRequest) => Promise<unknown> }) {
  return async ({ email, otp, type }: OTPMessage) => {
    if (type !== 'sign-in') throw new Error(`unsupported_otp_type:${type}`);
    await input.send({ FromEmailAddress: input.from, Destination: [email], Subject: '速刷登录验证码',
      Template: { TemplateID: input.templateId, TemplateData: JSON.stringify({ code: otp }) } });
  };
}
