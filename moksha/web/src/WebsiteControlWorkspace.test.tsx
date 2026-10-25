// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import BrowserAppShell from "./BrowserAppShell";
import WebsiteControlDialog from "./WebsiteControlDialog";
import { websiteControlReceived } from "./websiteControl";

it.each(["", "#wallet", "#settings", "#diagnostics"])(
  "keeps website approval accessible when the extension is on %s",
  async (hash) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    window.history.replaceState(null, "", `/${hash}`);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const answer = vi.fn(async () => {});
    websiteControlReceived(
      {
        id: "workspace-request",
        origin: "https://swap.example",
        command: {
          cmd: "cancel_swap",
          args: { swap_id: "swap", disable_auto_resume: true },
        },
      },
      answer,
    );
    try {
      await act(async () =>
        root.render(
          <BrowserAppShell
            walletReady={false}
            balance="0 BTC"
            connectionStatus="Connected"
            quoteStatus="Quote received"
            connectionColor="success"
            notices={null}
            walletPanel="Wallet content"
            settingsPanel="Settings content"
            diagnosticsPanel="Diagnostics content"
            approvalPanel={<WebsiteControlDialog />}
          >
            Swap content
          </BrowserAppShell>,
        ),
      );
      const dialog = container.querySelector('main [role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.closest('[aria-hidden="true"]')).toBeNull();
      expect(container.querySelector("main [hidden]")?.textContent).toContain(
        "content",
      );
      expect(answer).not.toHaveBeenCalled();
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            '[data-testid="website-control-decline"]',
          )!
          .click(),
      );
      expect(answer).toHaveBeenCalledWith("workspace-request", false);
    } finally {
      await act(async () => {
        websiteControlReceived(null, answer);
        root.unmount();
      });
      container.remove();
      window.history.replaceState(null, "", "/");
      vi.unstubAllGlobals();
    }
  },
);
