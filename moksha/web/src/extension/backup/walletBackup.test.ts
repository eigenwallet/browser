import { afterEach, describe, expect, it, vi } from "vitest";
import { BitcoinNetwork } from "gui-shared/models";
import { exportWalletBackup } from "@/engine-client/engine";
import { downloadWalletBackup } from "./walletBackup";

vi.mock("@/engine-client/engine", () => ({ exportWalletBackup: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const zip = (name: string, bytes: number[]) =>
  new File([new Uint8Array(bytes)], name, { type: "application/zip" });

describe("backup download", () => {
  it("downloads a fresh engine ZIP on every click and releases its URL", async () => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup)
      .mockReset()
      .mockResolvedValueOnce(zip("first.zip", [80, 75]))
      .mockResolvedValueOnce(zip("second.zip", [80, 75, 3, 4]));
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

  it.each([
    ["firefox", "ready"],
    ["firefox", "missing"],
    ["firefox", "loading"],
    ["chrome", "ready"],
  ] as const)("%s link with background page %s", async (target, state) => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup).mockResolvedValueOnce(zip("closing.zip", [80, 75]));
    const tabUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:closing");
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    const host = {
      createElement: vi.fn(() => link),
      body: { appendChild: vi.fn() },
    };
    const background = target === "firefox" && state === "ready";
    const backgroundUrl = vi.fn(() => "blob:closing");
    if (background)
      Object.assign(host, {
        defaultView: { URL: { createObjectURL: backgroundUrl }, setTimeout },
      });
    const getBackgroundPage = vi.fn(() => {
      if (state === "missing") return null;
      return { document: state === "loading" ? { ...host, body: null } : host };
    });
    vi.stubEnv("VITE_EXTENSION_BROWSER", target);
    vi.stubGlobal("browser", { extension: { getBackgroundPage } });
    vi.stubGlobal("document", background ? {} : host);

    await downloadWalletBackup(BitcoinNetwork.Testnet, "wallet-id");

    expect(getBackgroundPage).toHaveBeenCalledTimes(
      target === "firefox" ? 1 : 0,
    );
    expect(tabUrl).toHaveBeenCalledTimes(background ? 0 : 1);
    expect(backgroundUrl).toHaveBeenCalledTimes(background ? 1 : 0);
    expect(host.createElement).toHaveBeenCalledWith("a");
    expect(host.body.appendChild).toHaveBeenCalledWith(link);
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
  });

  it.each(["append", "click"])("releases the backup URL if %s throws", async (step) => {
    vi.useFakeTimers();
    vi.mocked(exportWalletBackup).mockResolvedValueOnce(zip("backup.zip", [80, 75]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:failed");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const failure = new Error("Download unavailable");
    const fail = () => {
      throw failure;
    };
    const link = { click: step === "click" ? fail : vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", {
      createElement: () => link,
      body: { appendChild: step === "append" ? fail : vi.fn() },
    });

    await expect(
      downloadWalletBackup(BitcoinNetwork.Testnet, "wallet-id"),
    ).rejects.toBe(failure);
    expect(revoke).toHaveBeenCalledWith("blob:failed");
    expect(link.remove).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledOnce();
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
