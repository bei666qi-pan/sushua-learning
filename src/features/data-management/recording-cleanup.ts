const recordingKey = /^course-recordings\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(?:wav\/)?\d+-[0-9a-f]{64}$/i;

/** Repeat exact-key deletion after interruption; S3 deletion of a missing key is idempotent. */
export async function drainTransferredRecordingCleanup(ports: {
  load(): Promise<string[]>;
  remove(keys: string[]): Promise<void>;
  mark(keys: string[]): Promise<void>;
}) {
  for (;;) {
    const keys = await ports.load();
    if (!keys.length) return;
    if (keys.length > 500 || keys.some(key => !recordingKey.test(key))) throw Error('invalid_recording_storage_key');
    await ports.remove(keys);
    await ports.mark(keys);
  }
}
