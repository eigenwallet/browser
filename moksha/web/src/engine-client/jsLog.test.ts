import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatJsLog,
  installJsLogCapture,
  installJsLogReceiver,
  makeJsLog,
  parseJsLog,
} from "./jsLog";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import { toLogLine, viewLines } from "@/shared/ui/logViewer/logLines";

describe("JsLog", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("parses JsLog distinctly from CliLog and filters by source", () => {
    const jsEntry = makeJsLog(
      "background",
      "WARN",
      "Website request failed",
      "Error: boom\n  at foo",
    );
    const rawJs = formatJsLog(jsEntry);
    expect(parseJsLog(rawJs)).toEqual(jsEntry);

    const jsLine = toLogLine({ hash: "1", log: rawJs });
    const engineLine = toLogLine({
      hash: "2",
      log: {
        timestamp: "2026-12-01T00:00:00Z",
        level: "INFO",
        target: "moksha_engine",
        fields: { message: "swap started" },
      },
    });

    expect(jsLine.source).toBe("js");
    expect(jsLine.jsContext).toBe("background");
    expect(jsLine.target).toBe("js:background");
    expect(jsLine.fields).toEqual([["stack", "Error: boom\n  at foo"]]);
    expect(engineLine.source).toBe("engine");

    const allLevels = new Set([
      "ERROR",
      "WARN",
      "INFO",
      "DEBUG",
      "TRACE",
    ] as const);
    expect(
      viewLines([jsLine, engineLine], {
        query: "",
        levels: allLevels,
        source: "js",
        foldRepeats: false,
      }).rows.map((r) => r.head.hash),
    ).toEqual(["1"]);

    expect(
      viewLines([jsLine, engineLine], {
        query: "",
        levels: allLevels,
        source: "engine",
        foldRepeats: false,
      }).rows.map((r) => r.head.hash),
    ).toEqual(["2"]);
  });

  it("accepts only ui JsLog records from the wallet tab or prompt window", async () => {
    let handler:
      | ((
          message: { type?: string; [k: string]: unknown },
          sender: NonNullable<ExtensionPort["sender"]>,
        ) => unknown)
      | undefined;
    const appended: string[][] = [];

    installJsLogReceiver(
      async (batch) => {
        appended.push(batch);
      },
      {
        runtime: {
          id: "ext-id",
          getURL: (path: string) => `moz-extension://ext-uuid/${path}`,
          sendMessage: vi.fn(),
          connect: vi.fn(),
          onConnect: { addListener: vi.fn() },
          onMessage: {
            addListener: (fn) => {
              handler = fn;
            },
            removeListener: vi.fn(),
          },
        },
      },
    );

    const validUiLine = formatJsLog(makeJsLog("ui", "INFO", "tab opened"));
    const spoofedBackgroundLine = formatJsLog(
      makeJsLog("background", "INFO", "spoofed"),
    );

    const walletSender = {
      id: "ext-id",
      url: "moz-extension://ext-uuid/index.html",
      tab: { id: 1 },
      frameId: 0,
    };

    await expect(
      handler!(
        { type: "moksha-append-js-logs", lines: [validUiLine] },
        {
          id: "ext-id",
          url: "https://evil.example/",
          tab: { id: 2 },
          frameId: 0,
        },
      ),
    ).rejects.toThrow("Only the extension's wallet tab may append JS logs");

    await expect(
      handler!(
        { type: "moksha-append-js-logs", lines: [validUiLine] },
        {
          id: "ext-id",
          url: "moz-extension://ext-uuid/widget.html",
          tab: { id: 2 },
          frameId: 0,
        },
      ),
    ).rejects.toThrow("Only the extension's wallet tab may append JS logs");

    await expect(
      handler!(
        { type: "moksha-append-js-logs", lines: [spoofedBackgroundLine] },
        walletSender,
      ),
    ).rejects.toThrow("Invalid UI JS log batch");

    await expect(
      handler!(
        { type: "moksha-append-js-logs", lines: ["fake cli log"] },
        walletSender,
      ),
    ).rejects.toThrow("Invalid UI JS log batch");

    await expect(
      handler!(
        { type: "moksha-append-js-logs", lines: [validUiLine] },
        walletSender,
      ),
    ).resolves.toEqual({ ok: true });
    expect(appended).toEqual([[validUiLine]]);
  });

  it("flushes an ERROR immediately after an in-flight flush completes", async () => {
    vi.useFakeTimers();
    let releaseFirst!: () => void;
    const batches: string[][] = [];
    const sink = vi.fn(
      (batch: string[]) =>
        new Promise<void>((resolve) => {
          batches.push(batch);
          if (batches.length === 1) {
            releaseFirst = resolve;
          } else {
            resolve();
          }
        }),
    );

    const stop = installJsLogCapture("background", sink);
    try {
      console.error("first error");
      expect(batches).toHaveLength(1);

      console.error("second error");
      expect(batches).toHaveLength(1);

      releaseFirst();
      await Promise.resolve();
      await Promise.resolve();

      expect(batches).toHaveLength(2);
      expect(parseJsLog(batches[1][0])?.message).toBe("second error");
    } finally {
      stop();
    }
  });
});
