// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import BrowserAppShell from "./BrowserAppShell";

it("keeps the page during automatic reopen and leaves setup after a manual open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const scrollTo = HTMLElement.prototype.scrollTo;
  HTMLElement.prototype.scrollTo = vi.fn();
  window.history.replaceState(null, "", "#settings");
  const render = (walletReady: boolean, reopeningWallet: boolean) =>
    act(async () => {
      root.render(
        <BrowserAppShell
          walletReady={walletReady}
          reopeningWallet={reopeningWallet}
          balance="0 BTC"
          notices={null}
          walletPanel={null}
          settingsPanel={null}
          diagnosticsPanel={null}
        >
          Home
        </BrowserAppShell>,
      );
    });
  try {
    await render(false, true);
    await render(true, true);
    expect(window.location.hash).toBe("#settings");
    expect(container.querySelector('[data-testid="app-page-settings"]')).not.toBeNull();

    await render(false, false);
    await render(true, true);
    expect(window.location.hash).toBe("");
    expect(container.querySelector('[data-testid="browser-primary-surface"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    HTMLElement.prototype.scrollTo = scrollTo;
    vi.unstubAllGlobals();
  }
});
