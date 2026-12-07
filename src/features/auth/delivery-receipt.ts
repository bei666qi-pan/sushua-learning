import { AsyncLocalStorage } from 'node:async_hooks';

type Delivery<T> = (message: T) => Promise<void>;

/** Better Auth catches mail delivery exceptions; retain the result for this HTTP request. */
export function createDeliveryReceipt<T>(delivery: Delivery<T>) {
  const requests = new AsyncLocalStorage<{ failed: boolean }>();
  return {
    deliver: async (message: T) => {
      try {
        await delivery(message);
      } catch {
        const request = requests.getStore();
        if (request) request.failed = true;
        // Provider errors may contain credentials or addresses; never pass them to Auth logs.
        throw new Error('otp_delivery_failed');
      }
    },
    handle: (handler: (request: Request) => Promise<Response>) => (request: Request) =>
      requests.run({ failed: false }, async () => {
        const response = await handler(request);
        if (requests.getStore()?.failed && response.ok) {
          return Response.json({ code: 'email_delivery_failed', message: '验证码发送失败，请稍后重试。' },
            { status: 503, headers: { 'Cache-Control': 'no-store' } });
        }
        return response;
      }),
  };
}
