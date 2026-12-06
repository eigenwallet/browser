import {
  STORAGE_RETRY_BUDGET_MS,
  WORKER_STORAGE_TIMEOUT_MS,
} from "./storageTimeouts";

interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}
interface StorageRequest {
  id: number;
  operation: string;
  key: unknown;
  value?: unknown;
}
interface StorageTimeout {
  operation: string;
  key: string;
}
type StorageResponse =
  { ok: true; value: unknown } | { ok: false; error: string };

type StorageClass = "file" | "cache";
interface ValidRequest {
  operation: "get" | "set" | "remove";
  key: string;
  storageClass: StorageClass;
  name: string;
  value: unknown;
}

export type LastWriteStatus = "none" | "succeeded" | "failed";

export interface StorageClassTelemetry {
  queueDepth: number;
  inFlight: number;
  completed: number;
  failed: number;
  retries: number;
  timeouts: number;
  lastLatencyMs: number | null;
  maxLatencyMs: number;
  lastWrite: LastWriteStatus;
}

export type StorageErrorKind = "validation" | "browser" | "timeout";

export interface StorageError {
  kind: StorageErrorKind;
  timestampMs: number;
  operation: string;
  key: string;
  message: string;
}

export interface StorageBridgeTelemetry {
  file: StorageClassTelemetry;
  cache: StorageClassTelemetry;
  keySizes: Record<string, number>;
  recentErrors: StorageError[];
}

export interface StorageBridge {
  settled: () => Promise<void>;
  telemetry: () => StorageBridgeTelemetry;
}

const RECENT_ERRORS = 20;
const FIRST_BACKOFF_MS = 100;

function storageClassOf(key: unknown): StorageClass | undefined {
  if (typeof key !== "string") return undefined;
  const match = /^(file|cache):.+/.exec(key);
  if (match === null) return undefined;
  return match[1] === "file" ? "file" : "cache";
}

function validate({
  operation,
  key,
  value,
}: StorageRequest): ValidRequest | Error {
  const storageClass = storageClassOf(key);
  if (storageClass === undefined || typeof key !== "string")
    return new Error("Invalid wallet storage key");
  if (operation !== "get" && operation !== "set" && operation !== "remove")
    return new Error("Unknown wallet storage operation");
  return { operation, key, storageClass, name: `moksha:${key}`, value };
}

function sizeOf(value: unknown): number | undefined {
  if (value instanceof Uint8Array) return value.byteLength;
  if (typeof value === "string") return value.length;
  return undefined;
}

function classTelemetry(): StorageClassTelemetry {
  return {
    queueDepth: 0,
    inFlight: 0,
    completed: 0,
    failed: 0,
    retries: 0,
    timeouts: 0,
    lastLatencyMs: null,
    maxLatencyMs: 0,
    lastWrite: "none",
  };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function extensionStorageBridge(
  area: StorageArea = (
    globalThis as unknown as { browser: { storage: { local: StorageArea } } }
  ).browser.storage.local,
): (worker: Worker) => StorageBridge {
  const lanes = new Map<string, Promise<void>>();
  let connection: Promise<unknown> | undefined;
  const classes = { file: classTelemetry(), cache: classTelemetry() };
  const keySizes = new Map<string, number>();
  const recentErrors: StorageError[] = [];

  const recordError = (
    kind: StorageErrorKind,
    operation: string,
    key: string,
    message: string,
  ) => {
    recentErrors.push({
      kind,
      timestampMs: Date.now(),
      operation,
      key,
      message,
    });
    if (recentErrors.length > RECENT_ERRORS) recentErrors.shift();
  };

  const recordSize = (key: string, value: unknown) => {
    const size = sizeOf(value);
    if (size === undefined) keySizes.delete(key);
    else keySizes.set(key, size);
  };

  const read = (name: string) => {
    const values = area.get(name);
    if (connection !== undefined) return values;
    const opened = values.then(() => undefined);
    connection = opened;
    opened.catch(() => {
      if (connection === opened) connection = undefined;
    });
    return values;
  };

  const call = async ({ operation, name, value }: ValidRequest) => {
    if (operation === "get") {
      const values = await read(name);
      return Object.hasOwn(values, name) ? values[name] : null;
    }
    await (connection ?? read(name));
    if (operation === "set") await area.set({ [name]: value });
    else await area.remove(name);
    return null;
  };

  const callWithRetry = async (
    request: ValidRequest,
    telemetry: StorageClassTelemetry,
  ) => {
    const deadline = Date.now() + STORAGE_RETRY_BUDGET_MS;
    for (let backoff = FIRST_BACKOFF_MS; ; backoff *= 2) {
      try {
        return await call(request);
      } catch (error) {
        if (Date.now() + backoff >= deadline) throw error;
        await sleep(backoff);
        telemetry.retries++;
      }
    }
  };

  const enqueue = (key: string, task: () => Promise<unknown>) => {
    const response = (lanes.get(key) ?? Promise.resolve()).then(task);
    const tail = response.then(
      () => undefined,
      () => undefined,
    );
    lanes.set(key, tail);
    void tail.then(() => {
      if (lanes.get(key) === tail) lanes.delete(key);
    });
    return response;
  };

  const handle = async (request: StorageRequest): Promise<StorageResponse> => {
    const received = Date.now();
    const valid = validate(request);
    if (valid instanceof Error) {
      recordError(
        "validation",
        String(request.operation),
        String(request.key),
        String(valid),
      );
      return { ok: false, error: String(valid) };
    }
    const telemetry = classes[valid.storageClass];
    telemetry.queueDepth++;
    try {
      const value = await enqueue(valid.key, async () => {
        telemetry.inFlight++;
        try {
          return await callWithRetry(valid, telemetry);
        } finally {
          telemetry.inFlight--;
        }
      });
      if (valid.operation === "remove") keySizes.delete(valid.key);
      else
        recordSize(valid.key, valid.operation === "set" ? valid.value : value);
      telemetry.completed++;
      if (valid.operation !== "get") telemetry.lastWrite = "succeeded";
      return { ok: true, value };
    } catch (error) {
      telemetry.failed++;
      if (valid.operation !== "get") telemetry.lastWrite = "failed";
      recordError("browser", valid.operation, valid.key, String(error));
      return { ok: false, error: String(error) };
    } finally {
      telemetry.queueDepth--;
      telemetry.lastLatencyMs = Date.now() - received;
      telemetry.maxLatencyMs = Math.max(
        telemetry.maxLatencyMs,
        telemetry.lastLatencyMs,
      );
    }
  };

  const recordTimeout = ({ operation, key }: StorageTimeout) => {
    recordError(
      "timeout",
      operation,
      key,
      `The worker stopped waiting after ${WORKER_STORAGE_TIMEOUT_MS / 1000} s`,
    );
    const storageClass = storageClassOf(key);
    if (storageClass === undefined) return;
    classes[storageClass].timeouts++;
    if (operation !== "get") classes[storageClass].lastWrite = "failed";
  };

  const settled = async () => {
    while (lanes.size > 0) await Promise.all(lanes.values());
  };

  const telemetry = (): StorageBridgeTelemetry => ({
    file: { ...classes.file },
    cache: { ...classes.cache },
    keySizes: Object.fromEntries(keySizes),
    recentErrors: recentErrors.map((error) => ({ ...error })),
  });

  return (worker) => {
    worker.addEventListener("message", (event) => {
      const data = event.data as {
        storageRequest?: StorageRequest;
        storageTimeout?: StorageTimeout;
      } | null;
      if (data?.storageTimeout) {
        event.stopImmediatePropagation();
        recordTimeout(data.storageTimeout);
        return;
      }
      const request = data?.storageRequest;
      if (!request) return;
      event.stopImmediatePropagation();
      void handle(request).then((response) => {
        worker.postMessage({ storageResponse: { id: request.id, response } });
      });
    });
    return { settled, telemetry };
  };
}
