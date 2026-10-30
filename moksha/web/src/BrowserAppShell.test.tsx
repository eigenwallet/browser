import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import BrowserAppShell, { appPageFromHash } from "./BrowserAppShell";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("browser app navigation", () => {
  it.each(["#settings", "#diagnostics"])(
    "keeps %s inside the extension",
    (hash) => {
      const markup = renderShellAt(hash, false);
      expect(appPageFromHash(hash, false)).toBe("swap");
      expect(markup).toContain('data-testid="browser-primary-surface"');
      expect(markup).not.toContain('data-testid="app-settings-open"');
      expect(markup).not.toContain("settings tools");
      expect(markup).not.toContain("diagnostics tools");
    },
  );
  it("has no dedicated site-management page", () => {
    const markup = renderShellAt("#sites");
    expect(appPageFromHash("#sites")).toBe("swap");
    expect(markup).toContain('data-testid="browser-primary-surface"');
    expect(markup).not.toContain('data-testid="app-page-sites"');
    expect(markup).not.toContain("Connected sites");
  });
  it("greys out the wallet button until there is a wallet", () => {
    const markup = renderShellAt("", true, false);
    expect(testElement(markup, "app-wallet-open")).toContain("Mui-disabled");
    expect(markup).toContain("No wallet");
    expect(testElement(renderShellAt(""), "app-wallet-open")).not.toContain(
      "Mui-disabled",
    );
  });
  it("keeps the logo in the header of the wallet page", () => {
    expect(renderShellAt("#wallet")).toContain('aria-label="eigenwallet"');
  });

  it("links every persistent control to its page hash", () => {
    const markup = renderShellAt("");

    expect(testElement(markup, "app-wallet-open")).toContain('href="#wallet"');
    expect(testElement(markup, "app-settings-open")).toContain(
      'href="#settings"',
    );
    expect(markup).not.toContain('data-testid="app-diagnostics-open"');
    expect(markup).toContain('data-testid="browser-primary-surface"');
    expect(markup).toContain('data-testid="test-swap-surface"');
    expect(markup).toContain('alt="eigenwallet"');
    expect(markup).not.toContain('data-testid="app-page-back"');
    expect(markup).not.toContain('data-testid="app-connection-status"');
  });

  it.each([
    ["#wallet", "app-page-wallet", "wallet tools", 'href="#"'],
    ["#settings", "app-page-settings", "settings tools", 'href="#"'],
    [
      "#diagnostics",
      "app-page-diagnostics",
      "diagnostics tools",
      'href="#settings"',
    ],
  ])("shows %s as a full page", (hash, testId, content, backHref) => {
    const markup = renderShellAt(hash);

    expect(markup).toContain(`data-testid="${testId}"`);
    expect(markup).toContain(content);
    expect(markup).not.toContain('data-testid="browser-primary-surface"');
    expect(markup).not.toContain('data-testid="test-swap-surface"');
    expect(testElement(markup, "app-page-back")).toContain(backHref);
    expect(testElement(markup, "app-home-logo")).toContain('href="#"');
    expect(testElement(markup, "app-home-wordmark")).toContain('href="#"');
    expect(markup).not.toContain('data-testid="app-connection-status"');
    expect(markup).toContain('data-testid="app-wallet-open"');
    expect(markup).toContain('data-testid="app-settings-open"');
    if (testId === "app-page-settings") {
      expect(testElement(markup, "app-diagnostics-open")).toContain(
        'href="#diagnostics"',
      );
    } else {
      expect(markup).not.toContain('data-testid="app-diagnostics-open"');
    }
  });

  it("returns to the swap surface when the page hash is cleared", () => {
    expect(appPageFromHash("#wallet")).toBe("wallet");
    expect(appPageFromHash("")).toBe("swap");

    const markup = renderShellAt("");
    expect(markup).toContain('data-testid="browser-primary-surface"');
    expect(markup).toContain('data-testid="test-swap-surface"');
  });

  it("ignores an unknown hash and removes the old sheet markup", () => {
    const markup = renderShellAt("#unknown");

    expect(appPageFromHash("#unknown")).toBe("swap");
    expect(markup).toContain('data-testid="browser-primary-surface"');
    expect(markup).not.toContain('data-testid="app-support-panel"');
    expect(markup).not.toContain('data-testid="app-support-panel-title"');
    expect(markup).not.toContain('data-testid="app-support-panel-close"');
    expect(markup).not.toContain("MuiDrawer");
  });
});

function renderShellAt(
  hash: string,
  walletControls = true,
  walletReady = true,
) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { hash } },
  });

  return renderToStaticMarkup(
    <BrowserAppShell
      walletControls={walletControls}
      walletReady={walletReady}
      balance="21 sats"
      notices={<span>notices</span>}
      walletPanel={<span>wallet tools</span>}
      settingsPanel={<span>settings tools</span>}
      diagnosticsPanel={<span>diagnostics tools</span>}
    >
      <span data-testid="test-swap-surface">swap surface</span>
    </BrowserAppShell>,
  );
}

function testElement(markup: string, testId: string) {
  const element = markup.match(
    new RegExp(`<[^>]+data-testid="${testId}"[^>]*>`),
  )?.[0];
  expect(element).toBeDefined();
  return element;
}
