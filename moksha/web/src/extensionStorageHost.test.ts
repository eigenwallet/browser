import { expect, it, vi } from "vitest";
// @ts-expect-error The extension loads this JavaScript entry directly.
import { installStorageHost } from "../firefox/storage.js";

function fixture() {
  let listener: (
    message: object,
    sender: object,
  ) => Promise<{ ok: boolean; value?: unknown; error?: string }>;
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const area = (data: Record<string, unknown>) => ({
    get: vi.fn(async (key: string) =>
      Object.hasOwn(data, key) ? { [key]: data[key] } : {},
    ),
    set: vi.fn(async (values: object) => {
      Object.assign(data, structuredClone(values));
    }),
    remove: vi.fn(async (key: string) => {
      delete data[key];
    }),
  });
  const api = {
    runtime: {
      id: "moksha",
      getURL: () => "moz-extension://test/index.html",
      onMessage: {
        addListener: (fn: typeof listener) => {
          listener = fn;
        },
      },
    },
    storage: { local: area(local), session: area(session) },
    tabs: { query: vi.fn(async () => [{ id: 1 }, { id: 2 }]) },
  };
  installStorageHost(api);
  const send = (operation: string, extra = {}, tab = 1, token = "first") =>
    listener(
      {
        type: "moksha-storage",
        session: token,
        operation,
        key: "file:wallet",
        ...extra,
      },
      { id: "moksha", url: api.runtime.getURL(), tab: { id: tab } },
    );
  return {
    api,
    local,
    send,
    raw: (message: object, sender: object) => listener(message, sender),
    restart: () => installStorageHost(api),
  };
}

it("acknowledges writes only after local storage resolves, and propagates failures", async () => {
  const { api, send } = fixture();
  expect((await send("claim")).ok).toBe(true);
  let finish!: () => void;
  api.storage.local.set.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let acknowledged = false;
  const pending = send("set", { value: [1, 2] }).then((result) => {
    acknowledged = true;
    return result;
  });
  await vi.waitFor(() => expect(api.storage.local.set).toHaveBeenCalled());
  expect(acknowledged).toBe(false);
  finish();
  expect((await pending).ok).toBe(true);
  api.storage.local.set.mockRejectedValueOnce(new Error("disk full"));
  expect(await send("set", { value: [3] })).toEqual({
    ok: false,
    error: "Error: disk full",
  });
});

it("preserves data and single-writer ownership across background restarts", async () => {
  const { send, restart } = fixture();
  await send("claim");
  await send("set", { value: [42] });
  restart();
  expect(await send("claim", {}, 2, "second")).toMatchObject({
    ok: false,
    code: "wallet_already_open",
  });
  expect((await send("get")).value).toEqual([42]);
  await send("claim", {}, 1, "reload");
  expect((await send("set", { value: [0] })).ok).toBe(false);
  expect((await send("get", {}, 1, "reload")).value).toEqual([42]);
});

it("allows a new wallet tab after the old tab has closed", async () => {
  const { api, send } = fixture();
  await send("claim");
  api.tabs.query.mockResolvedValueOnce([{ id: 2 }]);
  expect((await send("claim", {}, 2, "second")).ok).toBe(true);
  expect((await send("get")).ok).toBe(false);
});

it("authenticates wallet subpages while refusing sites, helpers, other extensions and non-owner tabs", async () => {
  const f = fixture();
  const sender = {
    id: "moksha",
    url: "moz-extension://test/index.html#diagnostics",
    tab: { id: 1 },
  };
  const message = {
    type: "moksha-storage",
    operation: "claim",
    session: "owner",
  };
  expect(await f.raw(message, sender)).toEqual({ ok: true, value: null });
  for (const altered of [
    { url: "https://swap.example/index.html#diagnostics" },
    { url: "moz-extension://test/captcha.html" },
    { url: "moz-extension://test/index.html?other=page" },
    { id: "other-extension" },
    { tab: undefined },
  ])
    expect((await f.raw(message, { ...sender, ...altered })).ok).toBe(false);
  const read = { ...message, operation: "get", key: "file:wallet" };
  expect((await f.raw(read, { ...sender, tab: { id: 2 } })).ok).toBe(false);
  expect((await f.raw({ ...read, session: "forged" }, sender)).ok).toBe(false);
});
