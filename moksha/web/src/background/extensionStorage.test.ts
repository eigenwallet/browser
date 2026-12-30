import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletStoreLostError } from "./walletStore";
import { extensionStorageBridge } from "./extensionStorage";

function fixture(onLoss?: () => void) {
  const data: Record<string, unknown> = {};
  const area = {
    get: vi.fn(async (key: string) =>
      Object.hasOwn(data, key) ? { [key]: data[key] } : {},
    ),
    set: vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(data, structuredClone(values));
    }),
    remove: vi.fn(async (key: string) => {
      delete data[key];
    }),
  };
  const worker = new EventTarget() as Worker;
  const responses = new Map<number, Record<string, unknown>>();
  worker.postMessage = (message: {
    storageResponse: { id: number; response: Record<string, unknown> };
  }) =>
    responses.set(message.storageResponse.id, message.storageResponse.response);
  const { settled, telemetry } = extensionStorageBridge(area, onLoss)(worker);
  let nextId = 0;
  const dispatch = (operation: string, extra: Record<string, unknown> = {}) => {
    const id = ++nextId;
    worker.dispatchEvent(
      new MessageEvent("message", {
        data: {
          storageRequest: { id, operation, key: "file:wallet", ...extra },
        },
      }),
    );
    return id;
  };
  const send = (operation: string, extra: Record<string, unknown> = {}) => {
    const id = dispatch(operation, extra);
    return vi.waitFor(() => {
      const found = responses.get(id);
      if (found === undefined) throw new Error("no response yet");
      return found;
    });
  };
  return { area, data, worker, responses, dispatch, send, settled, telemetry };
}

const ok = { ok: true, value: null };
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("keeps wallet entries under their own prefix and rejects other keys", async () => {
  const { data, send, telemetry } = fixture();
  await send("set", { value: [42] });
  expect(data).toEqual({ "moksha:file:wallet": [42] });
  expect(await send("get")).toEqual({ ok: true, value: [42] });
  expect(await send("get", { key: "settings:persist:x" })).toEqual({
    ok: false,
    error: "Error: Invalid wallet storage key",
  });
  expect(await send("rename")).toEqual({
    ok: false,
    error: "Error: Unknown wallet storage operation",
  });
  await send("remove");
  expect(await send("get")).toEqual({ ok: true, value: null });
  expect(telemetry().recentErrors).toEqual([
    {
      kind: "validation",
      timestampMs: expect.any(Number),
      operation: "get",
      key: "settings:persist:x",
      message: "Error: Invalid wallet storage key",
    },
    {
      kind: "validation",
      timestampMs: expect.any(Number),
      operation: "rename",
      key: "file:wallet",
      message: "Error: Unknown wallet storage operation",
    },
  ]);
});

it("acknowledges requests only after local storage resolves and reports when all have finished", async () => {
  const { area, data, send, settled } = fixture();
  await settled();
  let finish!: () => void;
  area.set.mockImplementationOnce(
    (values) =>
      new Promise<void>((resolve) => {
        finish = () => {
          Object.assign(data, values);
          resolve();
        };
      }),
  );
  const write = send("set", { value: [1, 2] });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalled());
  const read = send("get");
  let done = false;
  const waiting = settled().then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(area.get).toHaveBeenCalledOnce();
  expect(done).toBe(false);
  finish();
  await waiting;
  expect(await write).toEqual({ ok: true, value: null });
  expect(await read).toEqual({ ok: true, value: [1, 2] });
});

it("does not hold up a wallet file behind a stalled cache write", async () => {
  const { area, dispatch, send } = fixture();
  area.set.mockImplementationOnce(() => new Promise<void>(() => {}));
  dispatch("set", { key: "cache:rates", value: [1] });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalledOnce());
  expect(await send("set", { value: [2] })).toEqual(ok);
});

it("keeps the requests on one key in the order they arrived", async () => {
  const { area, data, send } = fixture();
  let finish!: () => void;
  area.set.mockImplementationOnce(
    (values) =>
      new Promise<void>((resolve) => {
        finish = () => {
          Object.assign(data, values);
          resolve();
        };
      }),
  );
  const first = send("set", { value: [1] });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalledOnce());
  const second = send("set", { value: [2] });
  await tick(10);
  expect(area.set).toHaveBeenCalledOnce();
  finish();
  expect(await first).toEqual(ok);
  expect(await second).toEqual(ok);
  expect(area.set.mock.calls.map(([values]) => values)).toEqual([
    { "moksha:file:wallet": [1] },
    { "moksha:file:wallet": [2] },
  ]);
  expect(data).toEqual({ "moksha:file:wallet": [2] });
});

it("opens the connection with one read for the first writes on several keys", async () => {
  const { area, send } = fixture();
  let open!: () => void;
  area.get.mockImplementationOnce(
    () =>
      new Promise<Record<string, unknown>>((resolve) => {
        open = () => resolve({});
      }),
  );
  const file = send("set", { value: [1] });
  const cache = send("set", { key: "cache:rates", value: [2] });
  await vi.waitFor(() => expect(area.get).toHaveBeenCalledOnce());
  await tick(10);
  expect(area.set).not.toHaveBeenCalled();
  open();
  expect(await file).toEqual(ok);
  expect(await cache).toEqual(ok);
  expect(area.get).toHaveBeenCalledOnce();
});

it("keeps the last known size of each key", async () => {
  const { send, telemetry } = fixture();
  await send("set", { value: new Uint8Array(5) });
  await send("set", { key: "cache:rates", value: "abc" });
  expect(telemetry().keySizes).toEqual({ "file:wallet": 5, "cache:rates": 3 });
  await send("remove");
  expect(telemetry().keySizes).toEqual({ "cache:rates": 3 });
});

it("records a request that the worker stopped waiting for", async () => {
  const { worker, telemetry } = fixture();
  const engine = vi.fn();
  worker.addEventListener("message", engine);
  worker.dispatchEvent(
    new MessageEvent("message", {
      data: {
        storageTimeout: { id: 1, operation: "set", key: "cache:rates", waitMs: 30_000 },
      },
    }),
  );
  expect(engine).not.toHaveBeenCalled();
  const { cache, file, recentErrors } = telemetry();
  expect(cache).toMatchObject({ timeouts: 1, lastWrite: "failed" });
  expect(file).toMatchObject({ timeouts: 0, lastWrite: "none" });
  expect(recentErrors).toEqual([
    {
      kind: "timeout",
      timestampMs: expect.any(Number),
      operation: "set",
      key: "cache:rates",
      message: "The worker stopped waiting after 30 s",
    },
  ]);
});

it("keeps a timed-out write failed until another write succeeds", async () => {
  const { area, worker, dispatch, send, settled, telemetry, data } = fixture();
  const key = "cache:rates";
  let release!: () => void;
  area.set.mockImplementationOnce(
    (values) =>
      new Promise<void>((resolve) => {
        release = () => {
          Object.assign(data, values);
          resolve();
        };
      }),
  );
  const id = dispatch("set", { key, value: "old" });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalledOnce());
  worker.dispatchEvent(
    new MessageEvent("message", {
      data: { storageTimeout: { id, operation: "set", key, waitMs: 30_000 } },
    }),
  );
  expect(telemetry().cache.lastWrite).toBe("failed");
  release();
  await settled();
  expect(await send("get", { key })).toEqual({ ok: true, value: "old" });
  expect(telemetry().cache).toMatchObject({
    lastWrite: "failed",
    timeouts: 1,
    completed: 2,
    queueDepth: 0,
  });
  expect(await send("set", { key, value: "new" })).toEqual(ok);
  expect(telemetry().cache.lastWrite).toBe("succeeded");
});

describe("with fake timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not undo a later successful write when a timed-out removal fails", async () => {
    const { area, worker, dispatch, telemetry } = fixture();
    let fail!: (error: Error) => void;
    area.remove.mockImplementationOnce(
      () => new Promise<void>((_, reject) => (fail = reject)),
    );
    const id = dispatch("remove");
    await vi.advanceTimersByTimeAsync(30_000);
    worker.dispatchEvent(
      new MessageEvent("message", {
        data: { storageTimeout: { id, operation: "remove", key: "file:wallet", waitMs: 30_000 } },
      }),
    );
    expect(telemetry().file.lastWrite).toBe("failed");
    dispatch("set", { key: "file:other", value: [1] });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry().file.lastWrite).toBe("succeeded");
    fail(new Error("storage unavailable"));
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry().file).toMatchObject({
      lastWrite: "succeeded",
      failed: 1,
      completed: 1,
      timeouts: 1,
    });
  });

  it("reports a lost wallet without retrying the same marker", async () => {
    const onLoss = vi.fn();
    const { area, responses, dispatch, telemetry } = fixture(onLoss);
    const error = new WalletStoreLostError();
    area.get.mockRejectedValue(error);
    const id = dispatch("get");
    await vi.advanceTimersByTimeAsync(0);
    expect(onLoss).toHaveBeenCalledOnce();
    expect(responses.get(id)).toEqual({ ok: false, error: String(error) });
    expect(telemetry().file).toMatchObject({ failed: 1, retries: 0 });
  });

  it("does not diagnose loss from a transient error with the same text", async () => {
    const onLoss = vi.fn();
    const { area, responses, dispatch } = fixture(onLoss);
    area.get.mockRejectedValueOnce(new Error(new WalletStoreLostError().message));
    const id = dispatch("get");
    await vi.advanceTimersByTimeAsync(100);
    expect(responses.get(id)).toEqual(ok);
    expect(onLoss).not.toHaveBeenCalled();
  });

  it("retries a failed write within the budget", async () => {
    const { area, responses, dispatch, telemetry } = fixture();
    const busy = new Error("busy");
    area.set
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy);
    const id = dispatch("set", { value: [1] });
    await vi.advanceTimersByTimeAsync(99);
    expect(area.set).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(area.set).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(area.set).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(400);
    expect(area.set).toHaveBeenCalledTimes(4);
    expect(responses.get(id)).toEqual(ok);
    expect(telemetry().file).toMatchObject({
      completed: 1,
      failed: 0,
      retries: 3,
      lastWrite: "succeeded",
    });
    expect(telemetry().recentErrors).toEqual([]);
  });

  it("answers with the error once the budget ends, and starts no attempt after it", async () => {
    const { area, responses, dispatch, settled, telemetry } = fixture();
    const start = Date.now();
    const attempts: number[] = [];
    area.set.mockImplementation(async () => {
      attempts.push(Date.now() - start);
      throw new Error("QuotaExceededError");
    });
    const id = dispatch("set", { value: [1] });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(responses.get(id)).toEqual({
      ok: false,
      error: "Error: QuotaExceededError",
    });
    await settled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toEqual([0, 100, 300, 700, 1_500, 3_100]);
    expect(telemetry().file).toMatchObject({
      completed: 0,
      failed: 1,
      retries: 5,
      inFlight: 0,
      queueDepth: 0,
      lastLatencyMs: 3_100,
      lastWrite: "failed",
    });
    expect(telemetry().recentErrors).toEqual([
      {
        kind: "browser",
        timestampMs: start + 3_100,
        operation: "set",
        key: "file:wallet",
        message: "Error: QuotaExceededError",
      },
    ]);

    area.set.mockResolvedValue(undefined);
    const next = dispatch("set", { value: [2] });
    await vi.advanceTimersByTimeAsync(0);
    expect(responses.get(next)).toEqual(ok);
    expect(telemetry().file.lastWrite).toBe("succeeded");
  });

  it("settles only when every lane is done, including a request that waits to retry", async () => {
    const { area, dispatch, settled, telemetry } = fixture();
    let releaseCache!: () => void;
    const cacheStall = new Promise<void>((resolve) => (releaseCache = resolve));
    let failFile = true;
    area.set.mockImplementation(async (values) => {
      if (Object.hasOwn(values, "moksha:cache:rates")) return cacheStall;
      if (!failFile) return;
      failFile = false;
      throw new Error("busy");
    });
    dispatch("set", { value: [1] });
    dispatch("set", { key: "cache:rates", value: [2] });
    await vi.advanceTimersByTimeAsync(0);
    let done = false;
    void settled().then(() => (done = true));

    await vi.advanceTimersByTimeAsync(50);
    expect(telemetry().file).toMatchObject({ inFlight: 1, retries: 0 });
    expect(done).toBe(false);

    await vi.advanceTimersByTimeAsync(50);
    expect(telemetry().file).toMatchObject({
      inFlight: 0,
      completed: 1,
      retries: 1,
    });
    expect(done).toBe(false);

    releaseCache();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});

it("opens the connection with a read before the first write of the page", async () => {
  const { area, send } = fixture();
  let open!: () => void;
  area.get.mockImplementationOnce(
    () =>
      new Promise<Record<string, unknown>>((resolve) => {
        open = () => resolve({});
      }),
  );
  const first = send("set", { value: [1] });
  await vi.waitFor(() => expect(area.get).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(area.set).not.toHaveBeenCalled();
  open();
  expect(await first).toEqual({ ok: true, value: null });
  await send("set", { value: [2] });
  await send("remove");
  expect(area.get).toHaveBeenCalledOnce();
});

function firefoxStorage() {
  const data: Record<string, unknown> = {};
  let transactions = Promise.resolve();
  const transaction = <T>(body: () => Promise<T>): Promise<T> => {
    const result = transactions.then(body);
    transactions = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const page = (opened: Promise<void>) => {
    let connection: Promise<void> | null = null;
    const connect = () => (connection ??= opened);
    let stall: Promise<void> | null = null;
    return {
      stallNextWrite(until: Promise<void>) {
        stall = until;
      },
      area: {
        get: async (key: string) => {
          await connect();
          return transaction(async () =>
            Object.hasOwn(data, key) ? { [key]: data[key] } : {},
          );
        },
        set: async (values: Record<string, unknown>) => {
          await connect();
          const until = stall;
          stall = null;
          await transaction(async () => {
            await until;
            Object.assign(data, structuredClone(values));
          });
        },
        remove: async (key: string) => {
          await connect();
          await transaction(async () => {
            delete data[key];
          });
        },
      },
    };
  };
  return { data, page };
}

function attach(area: Parameters<typeof extensionStorageBridge>[0]) {
  const worker = new EventTarget() as Worker;
  const responses = new Map<number, unknown>();
  worker.postMessage = (message: {
    storageResponse: { id: number; response: unknown };
  }) =>
    responses.set(message.storageResponse.id, message.storageResponse.response);
  const { settled } = extensionStorageBridge(area)(worker);
  let nextId = 0;
  const send = (operation: string, value?: unknown) => {
    const id = ++nextId;
    worker.dispatchEvent(
      new MessageEvent("message", {
        data: { storageRequest: { id, operation, key: "file:swaps", value } },
      }),
    );
    return id;
  };
  return { send, settled, responses };
}

it("keeps a write that outlives its page before the writes of the next page", async () => {
  const storage = firefoxStorage();
  const old = storage.page(Promise.resolve());
  const before = attach(old.area);
  before.send("get");
  await before.settled();
  let finishOldWrite!: () => void;
  old.stallNextWrite(
    new Promise<void>((resolve) => (finishOldWrite = resolve)),
  );
  before.send("set", ["old"]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(storage.data).toEqual({});

  const after = attach(storage.page(Promise.resolve()).area);
  const newer = after.send("set", ["new"]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(after.responses.has(newer)).toBe(false);

  finishOldWrite();
  await vi.waitFor(() =>
    expect(after.responses.get(newer)).toEqual({ ok: true, value: null }),
  );
  expect(storage.data).toEqual({ "moksha:file:swaps": ["new"] });
});
