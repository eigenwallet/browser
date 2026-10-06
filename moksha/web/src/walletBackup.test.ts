import { afterEach, describe, expect, it, vi } from "vitest";
import { BitcoinNetwork } from "gui-shared/models";
import { exportWalletBackup } from "./engine";
import { downloadWalletBackup } from "./walletBackup";

vi.mock("./engine", () => ({ exportWalletBackup: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("backup download", () => {
  it("requests a fresh archive on every click instead of reusing an earlier backup", async () => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup)
      .mockReset()
      .mockResolvedValueOnce({
        query_id: "first",
        filename: "first.zip",
        archive: [1],
      })
      .mockResolvedValueOnce({
        query_id: "second",
        filename: "second.zip",
        archive: [1, 2],
      });
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:backup");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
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
    expect(link.click).toHaveBeenCalledTimes(2);
    const bytes = await Promise.all(
      create.mock.calls.map(async ([blob]) =>
        Array.from(new Uint8Array(await (blob as Blob).arrayBuffer())),
      ),
    );
    expect(bytes).toEqual([[1], [1, 2]]);
    vi.runAllTimers();
  });

  it("downloads the engine's ZIP and releases the temporary URL", async () => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup).mockResolvedValue({
      query_id: "query",
      filename: "eigenwallet-2026-09-22_12-00Z-r37.zip",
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
    expect(exportWalletBackup).toHaveBeenCalledWith(
      BitcoinNetwork.Mainnet,
      "wallet-id",
    );
    expect(link.download).toBe("eigenwallet-2026-09-22_12-00Z-r37.zip");
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
    const blob = create.mock.calls[0][0];
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe("application/zip");
    expect(
      Array.from(new Uint8Array(await (blob as Blob).arrayBuffer())),
    ).toEqual([80, 75, 3, 4]);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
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
