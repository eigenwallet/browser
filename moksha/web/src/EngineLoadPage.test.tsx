import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import EngineLoadPage, { engineLoadProgress } from "./EngineLoadPage";

describe("EngineLoadPage", () => {
  it("owns the application surface while the Wasm bundle downloads", () => {
    const markup = renderToStaticMarkup(
      <EngineLoadPage
        load={{
          phase: "downloading",
          loaded: 3 * 1024 * 1024,
          total: 12 * 1024 * 1024,
        }}
        died={null}
        onReload={() => {}}
        reloadError={null}
      />,
    );

    expect(markup).toContain('data-testid="engine-load"');
    expect(markup).toContain("Loading the wallet engine");
    expect(markup).toContain("Downloading the engine");
    expect(markup).toContain("3.0 MB / 12.0 MB (25%)");
    expect(markup).toContain('aria-live="polite"');
  });

  it("reports indeterminate download and startup phases honestly", () => {
    expect(
      engineLoadProgress({ phase: "downloading", loaded: 1024, total: null }),
    ).toEqual({ label: "Downloading the engine — 0.0 MB", value: null });
    expect(engineLoadProgress({ phase: "starting" })).toEqual({
      label: "Starting the engine",
      value: null,
    });
  });

  it("keeps a startup failure on the full-page surface", () => {
    const markup = renderToStaticMarkup(
      <EngineLoadPage
        load={{ phase: "starting" }}
        died={{ reason: "Wasm instantiation failed" }}
        onReload={() => {}}
        reloadError="The extension's background page did not answer"
      />,
    );

    expect(markup).toContain("The engine stopped");
    expect(markup).toContain("background page did not answer");
    expect(markup).toContain("Wasm instantiation failed");
    expect(markup).toContain("Reload");
    expect(markup).toContain("Engine crashes");
  });
});
