import { afterEach, expect, it, vi } from "vitest";
import { extensionStorageBridge, WalletAlreadyOpen } from "./extensionStorage";

afterEach(() => vi.unstubAllGlobals());

it("distinguishes an occupied wallet from a storage failure before creating a worker", async () => {
  const sendMessage = vi.fn();
  vi.stubGlobal("browser", { runtime: { sendMessage } });
  sendMessage.mockResolvedValueOnce({
    ok: false,
    code: "wallet_already_open",
    error: "The wallet is open in another tab",
  });
  await expect(extensionStorageBridge()).rejects.toBeInstanceOf(
    WalletAlreadyOpen,
  );
  sendMessage.mockResolvedValueOnce({
    ok: false,
    error: "Storage is unavailable",
  });
  await expect(extensionStorageBridge()).rejects.toThrow(
    "Storage is unavailable",
  );
  expect(
    sendMessage.mock.calls.every(([request]) => request.operation === "claim"),
  ).toBe(true);
});

it("claims once and keeps the same owner session for worker storage requests", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, value: null });
  vi.stubGlobal("browser", { runtime: { sendMessage } });
  const attach = await extensionStorageBridge();
  const listeners = new EventTarget();
  const postMessage = vi.fn();
  attach({
    addEventListener: listeners.addEventListener.bind(listeners),
    postMessage,
  } as unknown as Worker);
  listeners.dispatchEvent(
    new MessageEvent("message", {
      data: { storageRequest: { id: 1, operation: "get", key: "file:wallet" } },
    }),
  );
  await vi.waitFor(() =>
    expect(postMessage).toHaveBeenCalledWith({
      storageResponse: { id: 1, response: { ok: true, value: null } },
    }),
  );
  expect(sendMessage.mock.calls[1][0]).toMatchObject({
    operation: "get",
    session: sendMessage.mock.calls[0][0].session,
  });
});
