import {getDb} from '@/lib/db';
import {indexNowKey, syncIndexNow} from './indexnow';

declare global { var __sushuaIndexNowLoop: ReturnType<typeof setTimeout> | undefined; }
export function startIndexNowRuntime() {
  if (process.env.INDEXNOW_ENABLED !== 'true' || globalThis.__sushuaIndexNowLoop) return;
  let failures = 0;
  const tick = async () => {
    let delay = 15 * 60 * 1000;
    try {
      const key = indexNowKey();
      if (!key) return;
      const result = await syncIndexNow(getDb(), key); failures = 0;
      if (result.submitted) console.info('indexnow_sync_accepted', result.submitted, result.status);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'indexnow_failed';
      console.error('indexnow_sync_failed', message);
      if (/indexnow_invalid_|indexnow_http_(400|401|403|404|422)/.test(message)) { globalThis.__sushuaIndexNowLoop = undefined; return; }
      failures++;
      delay = failures >= 5 ? 24 * 60 * 60 * 1000 : Math.min(60 * 60 * 1000, 60000 * 2 ** (failures - 1));
      if (failures >= 5) failures = 0;
    }
    globalThis.__sushuaIndexNowLoop = setTimeout(() => void tick(), delay);
    globalThis.__sushuaIndexNowLoop.unref();
  };
  globalThis.__sushuaIndexNowLoop = setTimeout(() => void tick(), 30000);
  globalThis.__sushuaIndexNowLoop.unref();
}
