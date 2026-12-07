type Locks = { request(name: string, options: { ifAvailable: true }, callback: (lock: object | null) => Promise<void>): Promise<unknown> };

export async function openPracticeLease<T>(input: { locks: Locks; name: string; signal?: AbortSignal; initialize(): T }): Promise<{ value: T; release(): void }> {
  input.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    void input.locks.request(input.name, { ifAvailable: true }, async lock => {
      if (!lock) { reject(new Error('practice_already_open')); return; }
      let release = () => {};
      try {
        input.signal?.throwIfAborted();
        // Initialization failures exit the lock callback; no orphaned pending lease.
        const value = input.initialize();
        const held = new Promise<void>(done => { release = done; });
        input.signal?.addEventListener('abort', release, { once: true });
        resolve({ value, release });
        await held;
      } catch (error) { reject(error); }
      finally { input.signal?.removeEventListener('abort', release); }
    }).catch(reject);
  });
}
