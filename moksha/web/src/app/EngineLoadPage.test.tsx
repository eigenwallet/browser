import { describe, expect, it, vi } from "vitest";
import { engineLoadProgress } from "./EngineLoadPage";

vi.mock("@/engine-client/engine", () => ({}));

describe("EngineLoadPage", () => {
  it.each([
    [
      { phase: "downloading", loaded: 3 * 1024 * 1024, total: 12 * 1024 * 1024 },
      { label: "Downloading the engine — 3.0 MB / 12.0 MB (25%)", value: 25 },
    ],
    [
      { phase: "downloading", loaded: 1024, total: null },
      { label: "Downloading the engine — 0.0 MB", value: null },
    ],
    [{ phase: "starting" }, { label: "Starting the engine", value: null }],
  ] as const)("reports the load progress of %o", (load, progress) => {
    expect(engineLoadProgress(load)).toEqual(progress);
  });
});
