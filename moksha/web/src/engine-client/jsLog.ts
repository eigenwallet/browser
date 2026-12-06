import { extensionApi } from "@/shared/lib/extensionApi";
import { fromWalletTab } from "@/extension/platform/walletTab";
import { appendLogs, RETAINED_LINES } from "./logArchive";

export type JsLogContext = "background" | "worker" | "ui";
export type JsLogLevel = "ERROR" | "WARN" | "INFO";

export interface JsLog {
  source: "js";
  context: JsLogContext;
  timestamp: string;
  level: JsLogLevel;
  message: string;
  stack?: string;
}

const APPEND_JS_LOGS_TYPE = "moksha-append-js-logs";
const FLUSH_INTERVAL_MS = 1_000;
const MAX_PENDING_JS_LOGS = 1_000;

export function makeJsLog(
  context: JsLogContext,
  level: JsLogLevel,
  message: string,
  stack?: string,
): JsLog {
  return {
    source: "js",
    context,
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(stack ? { stack } : {}),
  };
}

export function formatJsLog(entry: JsLog): string {
  return JSON.stringify(entry);
}

export function parseJsLog(raw: string): JsLog | null {
  if (!raw.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<JsLog>;
    if (candidate.source !== "js") return null;
    if (
      candidate.context !== "background" &&
      candidate.context !== "worker" &&
      candidate.context !== "ui"
    ) {
      return null;
    }
    if (
      candidate.level !== "ERROR" &&
      candidate.level !== "WARN" &&
      candidate.level !== "INFO"
    ) {
      return null;
    }
    if (
      typeof candidate.timestamp !== "string" ||
      typeof candidate.message !== "string"
    ) {
      return null;
    }
    if (candidate.stack !== undefined && typeof candidate.stack !== "string") {
      return null;
    }
    return {
      source: "js",
      context: candidate.context,
      timestamp: candidate.timestamp,
      level: candidate.level,
      message: candidate.message,
      ...(candidate.stack ? { stack: candidate.stack } : {}),
    };
  } catch {
    return null;
  }
}

function formatConsoleArgs(args: unknown[]): {
  message: string;
  stack?: string;
} {
  let stack: string | undefined;
  const parts = args.map((arg) => {
    if (arg instanceof Error) {
      if (stack === undefined && arg.stack) stack = arg.stack;
      return arg.message || String(arg);
    }
    if (typeof arg === "string") return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  return { message: parts.join(" "), stack };
}

export function installJsLogCapture(
  context: "background" | "ui",
  sink: (lines: string[]) => Promise<void>,
): () => void {
  const originalError = console.error.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalInfo = console.info.bind(console);

  let pending: string[] = [];
  let hasError = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let disposed = false;

  const scheduleFlush = (immediate: boolean) => {
    if (disposed || inFlight) return;
    if (immediate) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void flush();
      return;
    }
    timer ??= setTimeout(() => {
      timer = null;
      void flush();
    }, FLUSH_INTERVAL_MS);
  };

  const flush = async () => {
    if (disposed || inFlight || pending.length === 0) return;
    inFlight = true;
    const batch = pending;
    pending = [];
    hasError = false;
    try {
      await sink(batch);
    } catch (error) {
      originalError("Failed to persist JS logs:", error);
    } finally {
      inFlight = false;
      if (!disposed && pending.length > 0) {
        scheduleFlush(hasError);
      }
    }
  };

  const record = (level: JsLogLevel, message: string, stack?: string) => {
    if (disposed) return;
    pending.push(formatJsLog(makeJsLog(context, level, message, stack)));
    if (pending.length > MAX_PENDING_JS_LOGS) {
      pending = pending.slice(-MAX_PENDING_JS_LOGS);
    }
    if (level === "ERROR") hasError = true;
    scheduleFlush(level === "ERROR");
  };

  console.error = (...args: unknown[]) => {
    originalError(...args);
    const { message, stack } = formatConsoleArgs(args);
    record("ERROR", message, stack);
  };

  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    const { message, stack } = formatConsoleArgs(args);
    record("WARN", message, stack);
  };

  console.info = (...args: unknown[]) => {
    originalInfo(...args);
    const { message, stack } = formatConsoleArgs(args);
    record("INFO", message, stack);
  };

  const onError = (event: ErrorEvent) => {
    const error: unknown = event.error;
    const message =
      error instanceof Error
        ? error.message || String(error)
        : event.message || "Uncaught error";
    const stack = error instanceof Error ? error.stack : undefined;
    record("ERROR", message, stack);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    const message =
      reason instanceof Error
        ? `Unhandled rejection: ${reason.message || String(reason)}`
        : `Unhandled rejection: ${String(reason)}`;
    const stack = reason instanceof Error ? reason.stack : undefined;
    record("ERROR", message, stack);
  };

  globalThis.addEventListener?.("error", onError as EventListener);
  globalThis.addEventListener?.(
    "unhandledrejection",
    onUnhandledRejection as EventListener,
  );

  return () => {
    disposed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    console.error = originalError;
    console.warn = originalWarn;
    console.info = originalInfo;
    globalThis.removeEventListener?.("error", onError as EventListener);
    globalThis.removeEventListener?.(
      "unhandledrejection",
      onUnhandledRejection as EventListener,
    );
  };
}

type RuntimeApi = Pick<ReturnType<typeof extensionApi>, "runtime">;

export function installJsLogReceiver(
  append: (lines: string[]) => Promise<void> = appendLogs,
  api: RuntimeApi = extensionApi(),
): void {
  api.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== APPEND_JS_LOGS_TYPE) return undefined;
    if (!fromWalletTab(sender, api)) {
      return Promise.reject(
        new Error("Only the extension's wallet tab may append JS logs"),
      );
    }
    const lines = message.lines;
    if (
      !Array.isArray(lines) ||
      lines.length > RETAINED_LINES ||
      !lines.every((line): line is string => {
        if (typeof line !== "string") return false;
        const parsed = parseJsLog(line);
        return parsed !== null && parsed.context === "ui";
      })
    ) {
      return Promise.reject(new Error("Invalid UI JS log batch"));
    }
    return append(lines).then(() => ({ ok: true }));
  });
}

export async function forwardUiJsLogs(
  lines: string[],
  api: RuntimeApi = extensionApi(),
): Promise<void> {
  await api.runtime.sendMessage({ type: APPEND_JS_LOGS_TYPE, lines });
}
