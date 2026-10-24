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
  extensionStorageBridge(area)(worker);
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
  return { area, data, send };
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
  expect(area.get).not.toHaveBeenCalled();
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
