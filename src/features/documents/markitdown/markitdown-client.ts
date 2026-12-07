import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DocumentParseError } from "../document-parser";
import type { PdfTextProbe } from "../parse-router";

export type MarkItDownPage = { pageNumber: number; markdown: string };

export type MarkItDownConvertResult = {
  version: string;
  converter: string;
  pages: MarkItDownPage[];
  markdown: string;
  durationMs: number;
  firstPageMs?: number;
};

export type MarkItDownStreamHandlers = {
  onMeta?: (info: { version: string; converter: string }) => void;
  onPage?: (page: MarkItDownPage) => void | Promise<void>;
};

export type MarkItDownClient = {
  probe(mimeType: string, content: Uint8Array, signal: AbortSignal): Promise<PdfTextProbe>;
  convert(mimeType: string, content: Uint8Array, signal: AbortSignal): Promise<MarkItDownConvertResult>;
  convertStream?(
    mimeType: string,
    content: Uint8Array,
    signal: AbortSignal,
    handlers?: MarkItDownStreamHandlers | ((page: MarkItDownPage) => void | Promise<void>),
  ): Promise<MarkItDownConvertResult>;
};

const MIME_EXTENSION: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  // 仅供 parse-warmup 使用：生产路由不会把 text/plain 送给 MarkItDown，
  // 但预热需要一条极小的真实转换来焐热解释器（OS 页缓存 + .pyc）。
  "text/plain": ".txt",
};

export function defaultMarkItDownPython(): string {
  const configured = process.env.MARKITDOWN_PYTHON?.trim();
  if (configured) return configured;
  const venv = path.resolve(adapterRoot(), ".venv/bin/python");
  return existsSync(venv) ? venv : "python3";
}

export function createMarkItDownClient(input: {
  python?: string;
  script?: string;
  timeoutMs?: number;
} = {}): MarkItDownClient {
  const python = input.python?.trim() || defaultMarkItDownPython();
  const script = input.script?.trim()
    || process.env.MARKITDOWN_SCRIPT?.trim()
    || path.join(adapterRoot(), "sushua_markitdown/convert.py");
  const timeoutMs = input.timeoutMs ?? integerEnv("MARKITDOWN_TIMEOUT_MS", 120_000);
  return {
    probe(mimeType, content, signal) {
      return run(python, script, timeoutMs, "probe", mimeType, content, signal).then(probeFromPayload);
    },
    convert(mimeType, content, signal) {
      return convertStream(python, script, timeoutMs, mimeType, content, signal);
    },
    convertStream(mimeType, content, signal, handlers) {
      return convertStream(python, script, timeoutMs, mimeType, content, signal, normalizeHandlers(handlers));
    },
  };
}

function normalizeHandlers(
  handlers?: MarkItDownStreamHandlers | ((page: MarkItDownPage) => void | Promise<void>),
): MarkItDownStreamHandlers | undefined {
  if (!handlers) return undefined;
  if (typeof handlers === "function") return { onPage: handlers };
  return handlers;
}

function adapterRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/markitdown-adapter");
}

function integerEnv(name: string, fallback: number) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[0-9]+$/.test(raw)) return fallback;
  const value = Number(raw);
  return value >= 100 && value <= 1_800_000 ? value : fallback;
}

function probeFromPayload(payload: Record<string, unknown>): PdfTextProbe {
  const pages = Number(payload.pages);
  const chars = Number(payload.chars);
  const kind = payload.kind === "scanned" || payload.kind === "digital" ? payload.kind : "unknown";
  if (!Number.isInteger(pages) || pages < 1 || !Number.isFinite(chars) || chars < 0) {
    throw new DocumentParseError("markitdown_output_invalid", false);
  }
  return { pages, chars, kind };
}

/** 常驻版解析结果错误码映射，与一次性子进程路径（spawnJson/spawnNdjson）保持一致。 */
function serveFailure(payload: Record<string, unknown>): DocumentParseError {
  const code = typeof payload.error_code === "string" ? payload.error_code : "markitdown_unavailable";
  return new DocumentParseError(code === "document_format_unsupported" ? code : "markitdown_unavailable", true);
}

export type PersistentMarkItDownClient = MarkItDownClient & {
  /** 关闭常驻 Python 进程；进行中的请求以 document_parse_cancelled 失败。幂等。 */
  close(): Promise<void>;
};

/**
 * 常驻版 MarkItDown client：只在首个请求时拉起一次 `convert.py --serve`，
 * Python 解释器与重依赖（pdfminer/pdfplumber/…）只加载一次，之后所有任务复用。
 *
 * 语义保证：
 * - 请求串行（Python 侧同样单线程串行，避开 GIL 与跨请求状态污染）；
 * - 子进程崩溃/被杀 → 在飞请求失败，下一个请求自动重拉进程；
 * - 请求超时或 abort → 直接 SIGKILL 整个 daemon 再重启（fencing：
 *   Python 串行循环无法安全跳过一个正在跑的请求，杀进程是唯一不污染后续的做法）；
 * - 父进程退出时兜底杀子进程，避免孤儿；显式 close() 走 stdin EOF 优雅退出。
 */
export function createPersistentMarkItDownClient(input: {
  python?: string;
  script?: string;
  timeoutMs?: number;
  startupTimeoutMs?: number;
  log?: (message: string) => void;
} = {}): PersistentMarkItDownClient {
  const daemon = new PersistentMarkItDownDaemon({
    python: input.python?.trim() || defaultMarkItDownPython(),
    script: input.script?.trim()
      || process.env.MARKITDOWN_SCRIPT?.trim()
      || path.join(adapterRoot(), "sushua_markitdown/convert.py"),
    timeoutMs: input.timeoutMs ?? integerEnv("MARKITDOWN_TIMEOUT_MS", 120_000),
    startupTimeoutMs: input.startupTimeoutMs ?? integerEnv("MARKITDOWN_STARTUP_TIMEOUT_MS", 120_000),
    log: input.log,
  });
  return {
    probe(mimeType, content, signal) {
      return daemon.request("probe", mimeType, content, signal).then(probeFromPayload);
    },
    convert(mimeType, content, signal) {
      return daemon.request("convert", mimeType, content, signal).then(resultFromPayload);
    },
    convertStream(mimeType, content, signal, handlers) {
      return daemon.request("convert", mimeType, content, signal, normalizeHandlers(handlers)).then(resultFromPayload);
    },
    close() {
      return daemon.close();
    },
  };
}

type PendingServeRequest = {
  id: number;
  mode: "probe" | "convert";
  resolve: (payload: Record<string, unknown>) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
  onAbort: () => void;
  signal: AbortSignal;
  handlers?: MarkItDownStreamHandlers;
  pageCallbacks: Promise<void>[];
  pageQueue: Promise<void>;
  streamed: MarkItDownPage[];
  version: string;
  converter: string;
  settled: boolean;
};

class PersistentMarkItDownDaemon {
  private readonly python: string;
  private readonly script: string;
  private readonly timeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly log?: (message: string) => void;

  private child: ChildProcess | undefined;
  private starting: Promise<void> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private seq = 0;
  private readonly pendingById = new Map<number, PendingServeRequest>();
  private stderrTail = "";
  private closing = false;
  private readonly onProcessExit = () => this.killChild("SIGKILL");

  constructor(input: {
    python: string;
    script: string;
    timeoutMs: number;
    startupTimeoutMs: number;
    log?: (message: string) => void;
  }) {
    this.python = input.python;
    this.script = input.script;
    this.timeoutMs = input.timeoutMs;
    this.startupTimeoutMs = input.startupTimeoutMs;
    this.log = input.log;
    // 兜底：worker 被强杀时不留下孤儿 Python 进程。正常停止走 close() 的 EOF 握手。
    process.once("exit", this.onProcessExit);
  }

  async request(
    mode: "probe" | "convert",
    mimeType: string,
    content: Uint8Array,
    signal: AbortSignal,
    handlers?: MarkItDownStreamHandlers,
  ): Promise<Record<string, unknown>> {
    const extension = MIME_EXTENSION[mimeType];
    if (!extension) throw new DocumentParseError("document_format_unsupported", false);
    if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
    if (this.closing) throw new DocumentParseError("document_parse_cancelled", false);

    // 串行闸门：Python 侧一次只处理一个请求；chain 本身永不 reject。
    const previous = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => undefined);
    try {
      return await this.runOnce(mode, mimeType, extension, content, signal, handlers);
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    process.removeListener("exit", this.onProcessExit);
    await this.starting?.catch(() => undefined);
    this.failAll(new DocumentParseError("document_parse_cancelled", false));
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => {
        try { terminatePythonTree(child, "SIGKILL"); } catch { /* already gone */ }
        resolve();
      }, 2_000);
      child.once("close", () => { clearTimeout(force); resolve(); });
      // stdin EOF 后 serve() 读完循环正常退出；SIGKILL 仅作兜底。
      try { child.stdin?.end(); } catch { /* pipe gone */ }
    });
    this.child = undefined;
  }

  private async runOnce(
    mode: "probe" | "convert",
    mimeType: string,
    extension: string,
    content: Uint8Array,
    signal: AbortSignal,
    handlers?: MarkItDownStreamHandlers,
  ): Promise<Record<string, unknown>> {
    const temp = await mkdtemp(path.join(tmpdir(), "sushua-markitdown-"));
    const file = path.join(temp, `source${extension}`);
    await writeFile(file, content);
    try {
      await this.start();
      // abort 可能在 daemon 冷启动期间触发：对已 aborted 的 signal 后加监听器不保证补发，
      // 这里显式检查一次，避免请求发出后只能干等超时。
      if (signal.aborted) throw new DocumentParseError("document_parse_cancelled", false);
      const child = this.child;
      if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) {
        throw new DocumentParseError("markitdown_unavailable", true);
      }
      const id = ++this.seq;
      const payload = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const pending: PendingServeRequest = {
          id,
          mode,
          resolve,
          reject,
          timer: setTimeout(() => this.killPending(pending, new DocumentParseError("markitdown_unavailable", true)), this.timeoutMs),
          onAbort: () => this.killPending(pending, new DocumentParseError("document_parse_cancelled", false)),
          signal,
          handlers,
          pageCallbacks: [],
          pageQueue: Promise.resolve(),
          streamed: [],
          version: "unknown",
          converter: "markitdown",
          settled: false,
        };
        signal.addEventListener("abort", pending.onAbort, { once: true });
        this.pendingById.set(id, pending);
        child.stdin!.write(`${JSON.stringify({ id, mode, mime: mimeType, file })}\n`, (error) => {
          if (error) this.killPending(pending, new DocumentParseError("markitdown_unavailable", true));
        });
      });
      return payload;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  private start(): Promise<void> {
    if (this.child) return Promise.resolve();
    if (this.starting) return this.starting;
    const starting = this.spawnAndWaitReady()
      .catch((error: unknown) => {
        this.starting = undefined;
        throw error;
      })
      .then(() => { this.starting = undefined; });
    this.starting = starting;
    return starting;
  }

  private spawnAndWaitReady(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawnPython(this.python, [this.script, "--serve"], { stdin: "pipe" });
      } catch {
        reject(new DocumentParseError("markitdown_unavailable", true));
        return;
      }
      this.child = child;
      this.stderrTail = "";

      let settled = false;
      let leftover = "";
      const failStartup = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.child === child) this.child = undefined;
        try { terminatePythonTree(child, "SIGKILL"); } catch { /* already gone */ }
        reject(error);
      };
      const timer = setTimeout(() => failStartup(new Error("markitdown_daemon_start_timeout")), this.startupTimeoutMs);

      child.stderr?.on("data", (chunk: Buffer) => {
        this.stderrTail = `${this.stderrTail}${chunk.toString("utf8")}`.slice(-4_000);
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        leftover += chunk.toString("utf8");
        const lines = leftover.split("\n");
        leftover = lines.pop() ?? "";
        for (const line of lines) {
          const parsed = parseLine(line);
          if (!parsed) continue;
          if (parsed.event === "ready" && parsed.id === undefined) {
            if (settled) continue;
            settled = true;
            clearTimeout(timer);
            this.log?.("markitdown_daemon_ready");
            resolve();
            continue;
          }
          this.dispatch(parsed);
        }
      });
      child.on("error", (error) => {
        this.log?.(`markitdown_daemon_error:${error.message}`);
        if (!settled) {
          failStartup(new DocumentParseError("markitdown_unavailable", true));
          return;
        }
        // 代际守卫：被 killChild 摘除的旧进程事件迟到时，不能误伤已重启的新进程。
        if (this.child !== child) return;
        this.child = undefined;
        this.failAll(new DocumentParseError("markitdown_unavailable", true));
      });
      child.on("close", (code) => {
        const current = this.child === child;
        if (current) this.child = undefined;
        if (!settled) {
          this.log?.(`markitdown_daemon_exited_before_ready:${code ?? "unknown"}`);
          failStartup(new DocumentParseError("markitdown_unavailable", true));
          return;
        }
        // code 0 是 stdin EOF 的正常退出；非 0 才附带 stderr 尾部辅助排障。
        this.log?.(code === 0
          ? "markitdown_daemon_exited:0"
          : `markitdown_daemon_exited:${code ?? "unknown"}${this.stderrTail ? `:${this.stderrTail.trim().slice(-200)}` : ""}`);
        // 只让"当前代"的退出失败在飞请求；旧进程的迟到 close 由 kill 路径处理过了。
        if (current) this.failAll(new DocumentParseError("markitdown_unavailable", true));
      });
    });
  }

  private dispatch(payload: Record<string, unknown>) {
    if (typeof payload.id !== "number") return;
    const pending = this.pendingById.get(payload.id);
    if (!pending || pending.settled) return;

    if (payload.ok === false) {
      this.settleReject(pending, serveFailure(payload));
      return;
    }

    const event = payload.event;
    if (pending.mode === "probe") {
      // probe 只有一条终态响应。
      this.settleResolve(pending, payload);
      return;
    }

    if (event === "meta") {
      this.refreshPendingTimeout(pending);
      pending.version = typeof payload.version === "string" ? payload.version : pending.version;
      pending.converter = typeof payload.converter === "string" ? payload.converter : pending.converter;
      try { pending.handlers?.onMeta?.({ version: pending.version, converter: pending.converter }); } catch { /* 页面回调失败不拖垮解析 */ }
      return;
    }
    if (event === "page") {
      const pageNumber = Number(payload.pageNumber);
      const markdown = typeof payload.markdown === "string" ? payload.markdown : "";
      if (!Number.isInteger(pageNumber) || pageNumber < 1) return;
      this.refreshPendingTimeout(pending);
      const page = { pageNumber, markdown };
      pending.streamed.push(page);
      if (pending.handlers?.onPage) {
        pending.pageQueue = pending.pageQueue
          .then(() => Promise.resolve(pending.handlers?.onPage?.(page)))
          .then(() => undefined);
        pending.pageCallbacks.push(pending.pageQueue);
      }
      return;
    }
    if (event === "done" || payload.ok === true) {
      let done = payload;
      if (!Array.isArray(done.pages) || !done.pages.length) {
        done = { ...done, pages: pending.streamed };
      }
      if (typeof done.version !== "string") done = { ...done, version: pending.version };
      if (typeof done.converter !== "string") done = { ...done, converter: pending.converter };
      this.settleResolve(pending, done);
    }
  }

  private refreshPendingTimeout(pending: PendingServeRequest) {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(
      () => this.killPending(pending, new DocumentParseError("markitdown_unavailable", true)),
      this.timeoutMs,
    );
  }

  private settleResolve(pending: PendingServeRequest, payload: Record<string, unknown>) {
    if (pending.settled) return;
    pending.settled = true;
    this.pendingById.delete(pending.id);
    clearTimeout(pending.timer);
    pending.signal.removeEventListener("abort", pending.onAbort);
    // 与一次性路径一致：等待所有 onPage 回调完成后再交付终态。
    Promise.all(pending.pageCallbacks).then(
      () => pending.resolve(payload),
      () => pending.reject(new DocumentParseError("markitdown_unavailable", true)),
    );
  }

  private settleReject(pending: PendingServeRequest, error: Error) {
    if (pending.settled) return;
    pending.settled = true;
    this.pendingById.delete(pending.id);
    clearTimeout(pending.timer);
    pending.signal.removeEventListener("abort", pending.onAbort);
    pending.reject(error);
  }

  /** 超时/abort：先摘除在飞请求，再 SIGKILL 整个 daemon（fencing），随后由下个请求自动重启。 */
  private killPending(pending: PendingServeRequest, error: Error) {
    this.settleReject(pending, error);
    this.killChild("SIGKILL");
  }

  private failAll(error: Error) {
    for (const pending of this.pendingById.values()) {
      this.settleReject(pending, error);
    }
    this.pendingById.clear();
  }

  private killChild(signal: NodeJS.Signals) {
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    try { terminatePythonTree(child, signal); } catch { /* already gone */ }
  }
}

async function run(
  python: string,
  script: string,
  timeoutMs: number,
  mode: "probe" | "convert",
  mimeType: string,
  content: Uint8Array,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const extension = MIME_EXTENSION[mimeType];
  if (!extension) throw new DocumentParseError("document_format_unsupported", false);
  const temp = await mkdtemp(path.join(tmpdir(), "sushua-markitdown-"));
  const file = path.join(temp, `source${extension}`);
  await writeFile(file, content);
  try {
    const payload = await spawnJson(python, [
      script,
      "--mode", mode,
      "--mime", mimeType,
      "--file", file,
    ], timeoutMs, signal);
    if (payload.ok !== true && payload.event !== "done") {
      const code = typeof payload.error_code === "string" ? payload.error_code : "markitdown_unavailable";
      throw new DocumentParseError(code === "document_format_unsupported" ? code : "markitdown_unavailable", true);
    }
    return payload;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function convertStream(
  python: string,
  script: string,
  timeoutMs: number,
  mimeType: string,
  content: Uint8Array,
  signal: AbortSignal,
  handlers?: MarkItDownStreamHandlers,
): Promise<MarkItDownConvertResult> {
  const payload = await runStream(python, script, timeoutMs, mimeType, content, signal, handlers);
  if (payload.ok !== true && payload.event !== "done") {
    const code = typeof payload.error_code === "string" ? payload.error_code : "markitdown_unavailable";
    throw new DocumentParseError(code === "document_format_unsupported" ? code : "markitdown_unavailable", true);
  }
  return resultFromPayload(payload);
}

function resultFromPayload(payload: Record<string, unknown>): MarkItDownConvertResult {
  const pages = Array.isArray(payload.pages)
    ? payload.pages.flatMap((item, index) => {
      if (!item || typeof item !== "object") return [];
      const markdown = typeof (item as { markdown?: unknown }).markdown === "string"
        ? (item as { markdown: string }).markdown
        : "";
      return [{ pageNumber: index + 1, markdown }];
    })
    : [];
  const markdown = typeof payload.markdown === "string"
    ? payload.markdown
    : pages.map((page) => page.markdown).join("\n\n");
  if (!pages.length && !markdown.trim()) throw new DocumentParseError("markitdown_output_invalid", false);
  const firstPageMs = Number(payload.first_page_ms);
  return {
    version: typeof payload.version === "string" ? payload.version : "unknown",
    converter: typeof payload.converter === "string" ? payload.converter : "markitdown",
    pages: pages.length ? pages : [{ pageNumber: 1, markdown }],
    markdown,
    durationMs: Number.isFinite(Number(payload.duration_ms)) ? Number(payload.duration_ms) : 0,
    ...(Number.isFinite(firstPageMs) ? { firstPageMs } : {}),
  };
}

async function runStream(
  python: string,
  script: string,
  timeoutMs: number,
  mimeType: string,
  content: Uint8Array,
  signal: AbortSignal,
  handlers?: MarkItDownStreamHandlers,
): Promise<Record<string, unknown>> {
  const extension = MIME_EXTENSION[mimeType];
  if (!extension) throw new DocumentParseError("document_format_unsupported", false);
  const temp = await mkdtemp(path.join(tmpdir(), "sushua-markitdown-"));
  const file = path.join(temp, `source${extension}`);
  await writeFile(file, content);
  try {
    return await spawnNdjson(python, [
      script,
      "--mode", "convert",
      "--mime", mimeType,
      "--file", file,
    ], timeoutMs, signal, handlers);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function spawnJson(python: string, args: string[], timeoutMs: number, signal: AbortSignal) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DocumentParseError("document_parse_cancelled", false));
      return;
    }
    const child = spawnPython(python, args);
    const stdout: Buffer[] = [];
    const timer = setTimeout(() => {
      terminatePythonTree(child, "SIGKILL");
      reject(new DocumentParseError("markitdown_unavailable", true));
    }, timeoutMs);
    const onAbort = () => {
      terminatePythonTree(child, "SIGKILL");
      reject(new DocumentParseError("document_parse_cancelled", false));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.on("error", () => {
      cleanup();
      reject(new DocumentParseError("markitdown_unavailable", true));
    });
    child.on("close", (code) => {
      cleanup();
      if (code !== 0) {
        reject(new DocumentParseError("markitdown_unavailable", true));
        return;
      }
      try {
        const text = Buffer.concat(stdout).toString("utf8").trim();
        const line = text.split(/\n/).filter(Boolean).at(-1) ?? "";
        const parsed = JSON.parse(line) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new DocumentParseError("markitdown_output_invalid", false));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new DocumentParseError("markitdown_output_invalid", false));
      }
    });
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  });
}

function spawnNdjson(
  python: string,
  args: string[],
  timeoutMs: number,
  signal: AbortSignal,
  handlers?: MarkItDownStreamHandlers,
) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DocumentParseError("document_parse_cancelled", false));
      return;
    }
    const child = spawnPython(python, args);
    const callbacks: Promise<void>[] = [];
    const streamed: MarkItDownPage[] = [];
    let leftover = "";
    let done: Record<string, unknown> | undefined;
    let version = "unknown";
    let converter = "markitdown";
    let timer = setTimeout(() => {
      terminatePythonTree(child, "SIGKILL");
      reject(new DocumentParseError("markitdown_unavailable", true));
    }, timeoutMs);
    const onAbort = () => {
      terminatePythonTree(child, "SIGKILL");
      reject(new DocumentParseError("document_parse_cancelled", false));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let pageQueue = Promise.resolve();
    child.stdout.on("data", (chunk) => {
      leftover += Buffer.from(chunk).toString("utf8");
      const lines = leftover.split("\n");
      leftover = lines.pop() ?? "";
      for (const line of lines) {
        const payload = parseLine(line);
        if (!payload) continue;
        const event = payload.event;
        if (event === "meta") {
          refreshTimeout();
          version = typeof payload.version === "string" ? payload.version : version;
          converter = typeof payload.converter === "string" ? payload.converter : converter;
          handlers?.onMeta?.({ version, converter });
          continue;
        }
        if (event === "page") {
          const pageNumber = Number(payload.pageNumber);
          const markdown = typeof payload.markdown === "string" ? payload.markdown : "";
          if (!Number.isInteger(pageNumber) || pageNumber < 1) continue;
          refreshTimeout();
          const page = { pageNumber, markdown };
          streamed.push(page);
          if (handlers?.onPage) {
            pageQueue = pageQueue.then(() => Promise.resolve(handlers.onPage?.(page))).then(() => undefined);
            callbacks.push(pageQueue);
          }
          continue;
        }
        if (event === "done" || payload.ok === true) {
          done = payload;
        }
      }
    });
    child.on("error", () => {
      cleanup();
      reject(new DocumentParseError("markitdown_unavailable", true));
    });
    child.on("close", (code) => {
      cleanup();
      void Promise.all(callbacks).then(() => {
        if (code !== 0) {
          reject(new DocumentParseError("markitdown_unavailable", true));
          return;
        }
        const trailing = parseLine(leftover);
        if (trailing && (trailing.event === "done" || trailing.ok === true)) done = trailing;
        if (!done) {
          if (!streamed.length) {
            reject(new DocumentParseError("markitdown_output_invalid", false));
            return;
          }
          done = {
            event: "done",
            ok: true,
            version,
            converter,
            pages: streamed,
            markdown: streamed.map((page) => page.markdown).join("\n\n"),
            duration_ms: 0,
          };
        }
        if (!Array.isArray(done.pages) || !done.pages.length) {
          done = { ...done, version, converter, pages: streamed };
        }
        if (typeof done.version !== "string") done = { ...done, version };
        if (typeof done.converter !== "string") done = { ...done, converter };
        resolve(done);
      }, () => reject(new DocumentParseError("markitdown_unavailable", true)));
    });
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
    function refreshTimeout() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        terminatePythonTree(child, "SIGKILL");
        reject(new DocumentParseError("markitdown_unavailable", true));
      }, timeoutMs);
    }
  });
}

function parseLine(line: string): Record<string, unknown> | undefined {
  const text = line.trim();
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function spawnPython(python: string, args: string[], options: { stdin?: "ignore" | "pipe" } = {}) {
  const scriptPath = args[0] ?? "";
  const stubs = path.resolve(path.dirname(scriptPath), "../stubs");
  const pythonPath = [stubs, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const env = { ...process.env, PYTHONPATH: pythonPath, PYTHONUNBUFFERED: "1" };
  // stdio 以内联字面量元组传入，命中 ChildProcessByStdio 重载把 stdout 收窄为非空。
  // 一次性转换不需要 stdin；常驻 --serve 模式靠 stdin 投递 NDJSON 请求。
  return options.stdin === "pipe"
    ? spawn(python, args, { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", env })
    : spawn(python, args, { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", env });
}

/** PDF conversion forks workers. A private process group makes cancellation
 * terminate only this converter and its descendants, never the Node worker. */
function terminatePythonTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  }
  child.kill(signal);
}
