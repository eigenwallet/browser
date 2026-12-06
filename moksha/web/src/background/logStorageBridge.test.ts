import { describe, expect, it, vi } from "vitest";
import { logStorageBridge } from "./logStorageBridge";

describe("logStorageBridge", () => {
  it("accepts valid string batches, supports sync flushes, and rejects invalid payloads", async () => {
    const appended: string[][] = [];
    const responses: unknown[] = [];
    const listeners: ((event: MessageEvent) => void)[] = [];
    const fakeWorker = {
      addEventListener: (_: string, fn: (event: MessageEvent) => void) =>
        listeners.push(fn),
      postMessage: (msg: unknown) => responses.push(msg),
    } as unknown as Worker;

    logStorageBridge(async (batch) => {
      appended.push(batch);
    })(fakeWorker);

    const send = (data: unknown) =>
      listeners[0]({
        data,
        stopImmediatePropagation: vi.fn(),
      } as unknown as MessageEvent);

    send({ appendLogsRequest: { id: 1, lines: ["a", "b"] } });
    send({ appendLogsRequest: { id: 2, lines: [123] } });
    send({ appendLogsRequest: { lines: ["panic-line"] } });

    await vi.waitFor(() => expect(responses).toHaveLength(2));
    await vi.waitFor(() => expect(appended).toHaveLength(2));
    expect(appended).toEqual([["a", "b"], ["panic-line"]]);
    expect(responses).toContainEqual({
      appendLogsResponse: { id: 1, response: { ok: true } },
    });
    expect(responses).toContainEqual({
      appendLogsResponse: {
        id: 2,
        response: { ok: false, error: "Error: Invalid log batch" },
      },
    });
  });
});
