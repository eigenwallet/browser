import { afterEach, describe, expect, it, vi } from "vitest";
import { claimSingleTab } from "./singleTab";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("claimSingleTab", () => {
  it("rejects when the browser cannot make the lock request", async () => {
    vi.stubGlobal("navigator", {
      locks: {
        request: vi.fn().mockRejectedValue(new Error("lock service failed")),
      },
    });

    await expect(claimSingleTab()).rejects.toThrow("lock service failed");
  });

  it("reports a lock held by another tab without waiting", async () => {
    vi.stubGlobal("navigator", {
      locks: {
        request: vi
          .fn()
          .mockImplementation(
            async (
              _name: string,
              _options: LockOptions,
              callback: (lock: Lock | null) => void,
            ) => callback(null),
          ),
      },
    });

    await expect(claimSingleTab()).resolves.toEqual({ held: false });
  });
});
