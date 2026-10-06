import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readPersistentStoragePermission,
  requestPersistentStorage,
} from "./persistentStorage";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("requestPersistentStorage", () => {
  it("does not let one rejected prompt permanently block a retry", async () => {
    const persist = vi
      .fn()
      .mockRejectedValueOnce(new Error("permission prompt failed"))
      .mockResolvedValueOnce(true);
    vi.stubGlobal("navigator", { storage: { persist } });

    await expect(requestPersistentStorage()).rejects.toThrow(
      "permission prompt failed",
    );
    await expect(requestPersistentStorage()).resolves.toBe(true);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it("allows another prompt after the browser declines one", async () => {
    const persist = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.stubGlobal("navigator", { storage: { persist } });

    await expect(requestPersistentStorage()).resolves.toBe(false);
    await expect(requestPersistentStorage()).resolves.toBe(true);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it("reports a missing grant only when the browser can request one", async () => {
    const persisted = vi.fn().mockResolvedValue(false);
    vi.stubGlobal("navigator", {
      storage: { persisted, persist: vi.fn() },
    });

    await expect(readPersistentStoragePermission()).resolves.toBe("required");

    vi.stubGlobal("navigator", { storage: { persisted } });
    await expect(readPersistentStoragePermission()).resolves.toBe("unavailable");
  });
});
