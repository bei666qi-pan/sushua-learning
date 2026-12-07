/** Bound both streaming uploads and their read duration before buffering. */
export async function readCourseBody(request: Request, limit: number, timeoutMs = 30000): Promise<Buffer> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw Error('invalid_request');
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(Error('request_timeout')); void reader.cancel().catch(() => {}); }, timeoutMs);
  });
  try {
    while (true) {
      const row = await Promise.race([reader.read(), timeout]);
      if (row.done) break;
      size += row.value.length;
      if (size > limit) throw Error('invalid_request');
      chunks.push(row.value);
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
