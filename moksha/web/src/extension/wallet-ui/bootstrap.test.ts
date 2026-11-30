import { expect, it, vi } from "vitest";

vi.mock("@/app/main", () => ({
  startApplication: (connect: () => Promise<void>) => connect(),
}));

const call = vi.hoisted(() =>
  vi.fn<(name: string, args: unknown[]) => Promise<unknown>>(
    async () => undefined,
  ),
);
vi.mock("./walletUiClient", () => ({
  connectWalletUi: () => ({
    call,
    forward: vi.fn(),
    connectionLost: () => false,
    reloadOwner: vi.fn(),
    observeLogs: vi.fn(),
  }),
}));

it("installs the connection to the background page as the engine connection", async () => {
  vi.stubGlobal("browser", { runtime: {}, storage: { session: {} } });
  const { start } = await import("./bootstrap");
  await start();
  const { sendCommand } = await import("@/engine-client/engine");

  await sendCommand({ cmd: "sync_wallet" });

  expect(call.mock.calls).toEqual([["sendCommand", [{ cmd: "sync_wallet" }]]]);
  vi.unstubAllGlobals();
});
