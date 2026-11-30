// @vitest-environment jsdom
import type { CommandRequest } from "gui-shared/models";
import { expect, it, vi } from "vitest";

vi.mock("@/app/main", () => ({
  startApplication: (connect: () => Promise<void>) => connect(),
}));

const sent = vi.hoisted(() => [] as CommandRequest[]);
vi.mock("./engineConnection", () => ({
  ExtensionTransport: class {
    readonly kind = "channel";
    send(request: CommandRequest) {
      sent.push(request);
    }
    onMessage() {}
    close() {}
  },
}));

it("installs the extension transport as the engine connection", async () => {
  const { start } = await import("./bootstrap");
  await start();
  const { sendCommand } = await import("@/engine-client/engine");

  void sendCommand({ cmd: "sync_wallet" });

  expect(sent.map((request) => request.command)).toEqual([
    { cmd: "sync_wallet" },
  ]);
});
