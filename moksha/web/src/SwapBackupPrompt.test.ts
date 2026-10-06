import { configureStore } from "@reduxjs/toolkit";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { rpcReducer } from "gui-shared/store";
import { describe, expect, it, vi } from "vitest";
import SwapBackupPrompt from "./SwapBackupPrompt";

describe("swap backup prompt", () => {
  it("offers one prominent download action and a dismiss control", () => {
    const markup = renderToStaticMarkup(
      createElement(Provider, {
        store: configureStore({ reducer: { rpc: rpcReducer } }),
        children: createElement(SwapBackupPrompt, {
          onDownload: vi.fn(),
          onClose: vi.fn(),
        }),
      }),
    );
    expect(markup).toContain("Swap started!");
    expect(markup).toContain("Back up your swap data now.");
    expect(markup).toContain("Download backup");
    expect(markup).toContain('aria-label="Dismiss backup reminder"');
    expect(markup).toContain("Includes your seed. Keep this ZIP private.");
    expect(markup).toContain("text-transform:none");
    expect(markup).toContain("MuiButton-colorSuccess");
  });
});
