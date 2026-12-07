import type { MarkItDownClient } from "@/features/documents/markitdown/markitdown-client";

/** 解析预热超时上限：预热是尽力而为，不允许长时间阻塞或拖慢 worker 启动。 */
const WARMUP_TIMEOUT_MS = 120_000;
const WARMUP_MIME = "text/plain";
const WARMUP_CONTENT = "预热\n";

/** 常驻模式下，这次转换会顺带拉起 Python daemon（启动即预加载全部重依赖）；
 * 一次性子进程模式下，则至少把解释器二进制与 .pyc 焐进 OS 页缓存。
 * 无论哪种模式，预热失败都只降级（返回 false），绝不抛出或阻塞 worker 启动。 */
export async function warmupMarkItDown(input: {
  client: MarkItDownClient;
  timeoutMs?: number;
  log?: (message: string) => void;
}): Promise<boolean> {
  const { client, log } = input;
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("markitdown_warmup_timeout")), input.timeoutMs ?? WARMUP_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      client.convert(WARMUP_MIME, new Uint8Array(Buffer.from(WARMUP_CONTENT, "utf8")), new AbortController().signal),
      timeoutPromise,
    ]);
    clearTimeout(timer);
    log?.("parse_warmup_ready");
    return true;
  } catch (error) {
    clearTimeout(timer);
    log?.(`parse_warmup_skipped:${error instanceof Error ? error.message : "unknown"}`);
    return false;
  }
}
