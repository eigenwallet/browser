import { afterEach, describe, expect, it, vi } from "vitest";
import { BitcoinNetwork } from "gui-shared/models";
import { exportWalletBackup } from "@/engine-client/engine";
import { downloadWalletBackup } from "./walletBackup";

vi.mock("@/engine-client/engine", () => ({ exportWalletBackup: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("backup download", () => {
  it("downloads a fresh engine ZIP on every click and releases its URL", async () => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup)
      .mockReset()
      .mockResolvedValueOnce({
        query_id: "first",
        filename: "first.zip",
        archive: [80, 75],
      })
      .mockResolvedValueOnce({
        query_id: "second",
        filename: "second.zip",
        archive: [80, 75, 3, 4],
      });
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:backup");
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", {
      createElement: () => link,
      body: { appendChild: vi.fn() },
    });

    await downloadWalletBackup(BitcoinNetwork.Mainnet, "wallet-id");
    expect(link.download).toBe("first.zip");
    await downloadWalletBackup(BitcoinNetwork.Mainnet, "wallet-id");
    expect(link.download).toBe("second.zip");

    expect(exportWalletBackup).toHaveBeenCalledTimes(2);
    expect(exportWalletBackup).toHaveBeenCalledWith(
      BitcoinNetwork.Mainnet,
      "wallet-id",
    );
    expect(link.click).toHaveBeenCalledTimes(2);
    expect(link.remove).toHaveBeenCalledTimes(2);
    const blobs = create.mock.calls.map(([blob]) => blob as Blob);
    expect(blobs.map((blob) => blob.type)).toEqual([
      "application/zip",
      "application/zip",
    ]);
    const bytes = await Promise.all(
      blobs.map(async (blob) =>
        Array.from(new Uint8Array(await blob.arrayBuffer())),
      ),
    );
    expect(bytes).toEqual([
      [80, 75],
      [80, 75, 3, 4],
    ]);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:backup");
  });

  it("propagates export failures instead of downloading an empty file", async () => {
    vi.mocked(exportWalletBackup).mockRejectedValue(
      new Error("Storage unavailable"),
    );
    const create = vi.spyOn(URL, "createObjectURL");
    await expect(
      downloadWalletBackup(BitcoinNetwork.Mainnet, "wallet-id"),
    ).rejects.toThrow("Storage unavailable");
    expect(create).not.toHaveBeenCalled();
  });
});
