import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import BrowserAppShell, { appPageFromHash } from "./BrowserAppShell";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("browser app navigation", () => {
  it.each([
    ["#wallet", true, "wallet"],
    ["#settings", true, "settings"],
    ["#diagnostics", true, "diagnostics"],
    ["#wallet", false, "swap"],
    ["#settings", false, "swap"],
    ["#diagnostics", false, "swap"],
    ["#sites", true, "swap"],
    ["#unknown", true, "swap"],
    ["", true, "swap"],
  ] as const)(
    "maps %s with wallet controls %s to the %s page",
    (hash, walletControls, page) => {
      expect(appPageFromHash(hash, walletControls)).toBe(page);
    },
  );

  it("greys out the wallet button until there is a wallet", () => {
    const markup = renderShellAt("", true, false);
    expect(testElement(markup, "app-wallet-open")).toContain("Mui-disabled");
    expect(markup).toContain("No wallet");
    expect(testElement(renderShellAt(""), "app-wallet-open")).not.toContain(
      "Mui-disabled",
    );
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
