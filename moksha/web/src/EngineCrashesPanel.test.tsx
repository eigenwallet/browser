import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CrashStorageWarning } from "./EngineCrashesPanel";
import { type EngineCrash } from "./engineCrashes";

const state = vi.hoisted(() => ({
  reports: [] as EngineCrash[],
  saveError: null as string | null,
  historyError: null as string | null,
  unsavedReports: [] as EngineCrash[],
}));
vi.mock("./engineCrashes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engineCrashes")>()),
  browserCrashes: {
    subscribe: () => () => {},
    getSnapshot: () => state,
  },
}));

it("exposes storage failure and the full unsaved report beside runtime recovery actions", () => {
  state.saveError =
    "Could not save this crash. Copy it before reloading: quota exceeded";
  state.reports = [
    {
      id: "unsaved",
      occurredAt: "2026-09-22T01:00:00Z",
      network: "mainnet",
      wasmHash: "build",
      expectedWasmHash: "build",
      userAgent: "browser",
      detail: "panic at wallet.rs:42\nengine::wallet\nengine::run",
    },
  ];
  state.unsavedReports = state.reports;
  const markup = renderToStaticMarkup(<CrashStorageWarning />);
  expect(markup).toContain("Copy it before reloading");
  expect(markup).toContain("Copy crash report");
  expect(markup).toContain("engine::wallet\nengine::run");
  expect(markup).toContain('tabindex="0"');
  state.saveError = null;
  state.unsavedReports = [];
  state.historyError = "Could not read crash history";
  expect(renderToStaticMarkup(<CrashStorageWarning />)).toBe("");
});
