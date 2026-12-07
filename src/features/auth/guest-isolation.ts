/** The unfinished merge workflow can be exercised only against an explicit non-production origin. */
export function guestMergeTestEnabled(request: Request, appURL: string | undefined, enabled: boolean): boolean {
  if (!enabled) return false;
  try {
    const app = new URL(appURL ?? ''), incoming = new URL(request.url);
    return app.origin === incoming.origin && app.hostname !== 'sushua.versecraft.cn';
  } catch { return false; }
}
