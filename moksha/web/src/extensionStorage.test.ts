import { expect, it, vi } from "vitest";
import { extensionStorageBridge } from "./extensionStorage";

function fixture() {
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
  const responses: { id: number; response: Record<string, unknown> }[] = [];
  worker.postMessage = (message: {
    storageResponse: (typeof responses)[number];
  }) => responses.push(message.storageResponse);
  const settled = extensionStorageBridge(area)(worker);
  let nextId = 0;
  const send = (operation: string, extra: Record<string, unknown> = {}) => {
    const id = ++nextId;
    worker.dispatchEvent(
      new MessageEvent("message", {
        data: {
          storageRequest: { id, operation, key: "file:wallet", ...extra },
        },
      }),
    );
    return vi.waitFor(() => {
      const found = responses.find((response) => response.id === id);
      if (found === undefined) throw new Error("no response yet");
      return found.response;
    });
  };
  return { area, data, send, settled };
}

it("acknowledges writes only after local storage resolves, and propagates failures", async () => {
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
  const write = send("set", { value: [1, 2] });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalled());
  const read = send("get");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(area.get).toHaveBeenCalledOnce();
  finish();
  expect(await write).toEqual({ ok: true, value: null });
  expect(await read).toEqual({ ok: true, value: [1, 2] });
  area.set.mockRejectedValueOnce(new Error("disk full"));
  expect(await send("set", { value: [3] })).toEqual({
    ok: false,
    error: "Error: disk full",
  });
  expect(await send("set", { value: [4] })).toEqual({ ok: true, value: null });
});

it("keeps wallet entries under their own prefix and rejects other keys", async () => {
  const { data, send } = fixture();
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
});

it("reports when every request it received has finished", async () => {
  const { area, send, settled } = fixture();
  await settled();
  let finish!: () => void;
  area.set.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  const write = send("set", { value: [1] });
  await vi.waitFor(() => expect(area.set).toHaveBeenCalled());
  let done = false;
  const waiting = settled().then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(done).toBe(false);
  finish();
  await waiting;
  expect(await write).toEqual({ ok: true, value: null });
  area.set.mockRejectedValueOnce(new Error("disk full"));
  await send("set", { value: [2] });
  await settled();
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
  const settled = extensionStorageBridge(area)(worker);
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
