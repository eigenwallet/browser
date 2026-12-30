import { expect, it, vi } from "vitest";
import {
  backgroundStartupFailure,
  installBootstrap,
  recoverBackground,
} from "./backgroundBootstrap";

const walletTab = {
  id: "moksha",
  url: "moz-extension://wallet/index.html#settings",
  tab: { id: 4 },
  frameId: 0,
};

function fixture() {
  let receive!: (message: { type?: string }, sender: object) => unknown;
  const api = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      onMessage: {
        addListener: (fn: typeof receive) => {
          receive = fn;
        },
      },
    },
  };
  let finish!: (error?: Error) => void;
  const started = new Promise<void>((resolve, reject) => {
    finish = (error) => (error === undefined ? resolve() : reject(error));
  });
  started.catch(() => undefined);
  const restart = vi.fn();
  installBootstrap(started, restart, api as never);
  const ask = (type: string, sender: object = walletTab) =>
    receive({ type }, sender) as Promise<unknown>;
  return { ask, finish, restart, receive };
}

it.each([
  [new Error("module missing"), { state: "failed", error: "module missing" }],
  [undefined, { state: "ready" }],
])(
  "reports the start (%s) to the wallet tab and retries only a failed one",
  async (error, status) => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      expect(await f.ask("moksha-bootstrap-status")).toEqual({
        state: "starting",
      });
      await expect(f.ask("moksha-bootstrap-retry")).rejects.toThrow(
        "did not fail",
      );
      f.finish(error);
      await Promise.resolve();
      expect(await f.ask("moksha-bootstrap-status")).toEqual(status);
      if (error === undefined) {
        await expect(f.ask("moksha-bootstrap-retry")).rejects.toThrow(
          "did not fail",
        );
      } else {
        expect(await f.ask("moksha-bootstrap-retry")).toEqual({ ok: true });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(f.restart).toHaveBeenCalledTimes(error === undefined ? 0 : 1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  [
    "a website",
    { id: "moksha", url: "https://site.test/", tab: { id: 2 }, frameId: 0 },
  ],
  ["a framed wallet page", { ...walletTab, frameId: 3 }],
  ["another extension", { ...walletTab, id: "other" }],
  [
    "another extension page",
    { ...walletTab, url: "moz-extension://wallet/other.html" },
  ],
])("refuses startup status and retry to %s", async (_name, sender) => {
  const f = fixture();
  f.finish(new Error("module missing"));
  await Promise.resolve();
  await expect(f.ask("moksha-bootstrap-status", sender)).rejects.toThrow(
    "wallet tab",
  );
  await expect(f.ask("moksha-bootstrap-retry", sender)).rejects.toThrow(
    "wallet tab",
  );
  expect(f.restart).not.toHaveBeenCalled();
  expect(f.receive({ type: "moksha-site-connect" }, sender)).toBeUndefined();
});

it("retries a failed start from a wallet tab, and only reconnects otherwise", async () => {
  for (const [status, retried] of [
    [{ state: "failed", error: "module missing" }, true],
    [{ state: "ready" }, false],
    [{ state: "starting" }, false],
  ] as const) {
    const sendMessage = vi.fn(async (message: { type: string }) =>
      message.type === "moksha-bootstrap-status" ? status : { ok: true },
    );
    const api = { runtime: { sendMessage } } as never;
    const reload = vi.fn();
    await recoverBackground(reload, api);
    expect(reload).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledTimes(retried ? 2 : 1);
    if (retried)
      expect(sendMessage).toHaveBeenLastCalledWith({
        type: "moksha-bootstrap-retry",
      });
    expect(await backgroundStartupFailure(api)).toBe(
      status.state === "failed" ? "module missing" : null,
    );
  }
});

it("reloads a wallet tab when the background page refuses its startup query", async () => {
  const sendMessage = vi.fn(() =>
    Promise.reject(
      new Error(
        "Could not establish connection. Receiving end does not exist.",
      ),
    ),
  );
  const reload = vi.fn();
  await recoverBackground(reload, { runtime: { sendMessage } } as never);
  expect(reload).toHaveBeenCalledOnce();
  expect(sendMessage).toHaveBeenCalledOnce();
  expect(sendMessage).toHaveBeenCalledWith({ type: "moksha-bootstrap-status" });
});

it("reloads a wallet tab when the background page never answers", async () => {
  vi.useFakeTimers();
  try {
    const sendMessage = vi.fn(() => new Promise(() => undefined));
    const reload = vi.fn();
    const recovered = recoverBackground(reload, {
      runtime: { sendMessage },
    } as never);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await recovered;
    expect(reload).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("bounds the startup diagnosis when the owner never answers", async () => {
  vi.useFakeTimers();
  try {
    const sendMessage = vi.fn(() => new Promise(() => undefined));
    const failed = backgroundStartupFailure({ runtime: { sendMessage } } as never);
    const rejected = expect(failed).rejects.toThrow("did not answer");
    await vi.advanceTimersByTimeAsync(2_000);
    await rejected;
    expect(sendMessage).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reloads once when a failed owner never acknowledges its retry", async () => {
  vi.useFakeTimers();
  try {
    const sendMessage = vi.fn()
      .mockResolvedValueOnce({ state: "failed", error: "module missing" })
      .mockImplementationOnce(() => new Promise(() => undefined));
    const reload = vi.fn();
    const recovering = recoverBackground(reload, { runtime: { sendMessage } } as never);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reload).toHaveBeenCalledOnce();
    await recovering;
    expect(sendMessage).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
