// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrowserAppShell from "./BrowserAppShell";

describe("browser app shell", () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollTo = HTMLElement.prototype.scrollTo;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    HTMLElement.prototype.scrollTo = vi.fn();
    window.history.replaceState(null, "", "/");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    HTMLElement.prototype.scrollTo = scrollTo;
    vi.unstubAllGlobals();
  });

  const render = (
    walletScreensEnabled = true,
    tipsOpen = false,
    setup: ((shown: boolean) => ReactNode) | null = null,
    notices: ReactNode = null,
  ) =>
    act(async () => {
      root.render(
        <BrowserAppShell
          walletReady={walletScreensEnabled}
          walletScreensEnabled={walletScreensEnabled}
          notices={notices}
          setup={setup}
          history={<span>history tools</span>}
          transactions={<span>transaction tools</span>}
          wallet={<span>wallet tab tools</span>}
          withdraw={<span>withdraw form</span>}
          recovery={<span data-testid="test-recovery">recovery tools</span>}
          settings={{
            appearance: <span>appearance tools</span>,
            bitcoin: <span>bitcoin tools</span>,
            monero: <span>monero tools</span>,
            sync: <span>sync tools</span>,
            swap: <span>swap tools</span>,
            sites: <span>site tools</span>,
            wallet: <span>wallet tools</span>,
            engine: <span>engine tools</span>,
          }}
          engineState={{ tone: "success", word: "Running" }}
          setupTipsOpen={tipsOpen}
          diagnostics={({ section, onSectionChange, layout }) =>
            layout({
              tabs: (
                <button
                  data-testid="test-diagnostics-tab"
                  onClick={() => onSectionChange("Storage")}
                >
                  {section}
                </button>
              ),
              content: <span>diagnostics tools</span>,
            })
          }
          statusBar={<span data-testid="test-status-bar">status</span>}
        >
          <span>swap surface</span>
        </BrowserAppShell>,
      );
    });
  const item = (testId: string) =>
    container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const main = () => container.querySelector("main");
  const text = (element: Element | null) => {
    const copy = element?.cloneNode(true) as Element | undefined;
    copy?.querySelector("h1")?.remove();
    return copy?.textContent;
  };
  const goTo = (hash: string) =>
    act(async () => {
      window.location.hash = hash;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

  it("opens the page of the hash and of a clicked tab", async () => {
    window.history.replaceState(null, "", "#history");
    await render();
    expect(text(main())).toBe("history tools");
    expect(item("app-tab-history")?.getAttribute("aria-selected")).toBe("true");

    await act(async () => item("app-tab-wallet")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe("#wallet");
    expect(text(main())).toBe("wallet tab tools");

    await act(async () => item("app-tab-swap")!.click());
    await goTo(window.location.hash);
    expect(text(item("browser-primary-surface"))).toBe("swap surface");
    expect(item("test-status-bar")).not.toBeNull();
  });

  it.each(["", "#settings/sync", "#diagnostics"])(
    "draws the wallet on %o as one window on the desk",
    async (hash) => {
      window.history.replaceState(null, "", hash || "/");
      await render();
      const frame = item("browser-app");
      expect(frame?.parentElement).toBe(item("app-desk"));
      expect(item("app-desk")?.childElementCount).toBe(1);
      for (const part of [
        container.querySelector("header"),
        item("app-tab-row"),
        main(),
        item("test-status-bar"),
      ])
        expect(frame?.contains(part)).toBe(true);
    },
  );

  it("disables the tabs that need a wallet and shows the Swap tab for them", async () => {
    window.history.replaceState(null, "", "#transactions");
    await render(false);

    for (const tab of ["history", "transactions", "wallet", "withdraw"])
      expect(item(`app-tab-${tab}`)?.className).toContain("Mui-disabled");
    expect(item("app-tab-swap")?.className).not.toContain("Mui-disabled");
    expect(text(item("browser-primary-surface"))).toBe("swap surface");

    await act(async () => item("app-settings-open")!.click());
    await goTo(window.location.hash);
    expect(text(main())).toContain("appearance tools");
  });

  it("shows the setup on the Wallet tab, with the other main tabs off, and keeps it mounted but hidden on Settings", async () => {
    await render(false, false, (shown) => (
      <input data-testid="test-setup" data-shown={String(shown)} />
    ));
    const layer = item("app-setup-layer")!;
    expect(main()).toBe(layer);
    const frame = item("browser-app")!;
    expect(getComputedStyle(frame).overflowY).toBe("auto");
    expect(item("app-tab-wallet")?.getAttribute("aria-selected")).toBe("true");
    expect(item("app-tab-wallet")?.className).not.toContain("Mui-disabled");
    for (const tab of ["swap", "history", "transactions", "withdraw"])
      expect(item(`app-tab-${tab}`)?.className).toContain("Mui-disabled");
    expect(window.location.hash).toBe("#wallet");
    expect(layer.firstElementChild?.getAttribute("aria-labelledby")).toBe(
      "tab-wallet",
    );
    expect(
      [...container.querySelectorAll("h1")].map((h1) => h1.textContent),
    ).toEqual(["Wallet"]);
    expect(item("content-frame")).toBeNull();
    expect(container.textContent).not.toContain("swap surface");
    expect(container.textContent).not.toContain("wallet tab tools");
    const input = item("test-setup") as HTMLInputElement;
    expect(input.dataset.shown).toBe("true");
    input.value = "typed";

    await act(async () => item("app-settings-open")!.click());
    await goTo(window.location.hash);
    expect(text(main())).toBe("appearance tools");
    expect(layer.hidden).toBe(true);
    expect(item("test-setup")).toBe(input);
    expect(input.dataset.shown).toBe("false");

    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(layer.hidden).toBe(false);
    expect(item("app-tab-wallet")?.getAttribute("aria-selected")).toBe("true");
    expect(window.location.hash).toBe("#wallet");
    expect(item("test-setup")).toBe(input);
    expect(input.value).toBe("typed");
    expect(document.activeElement).toBe(layer);
  });

  it("opens the Swap tab when the wallet opens after the setup, whatever the hash was", async () => {
    window.history.replaceState(null, "", "#history");
    const setup = () => <span>setup</span>;
    await render(false, false, setup);
    expect(window.location.hash).toBe("#wallet");
    await act(async () => item("app-tab-wallet")!.click());
    await goTo(window.location.hash);

    await render(true, false, null);
    expect(window.location.hash).toBe("");
    expect(text(item("browser-primary-surface"))).toBe("swap surface");
  });

  it("shows the notices with the setup only while the setup shows", async () => {
    const notice = <span data-testid="test-notice">engine stopped</span>;
    const setup = () => <span>setup</span>;
    await render(false, false, setup, notice);
    expect(item("app-setup-layer")?.contains(item("test-notice"))).toBe(true);

    await act(async () => item("app-settings-open")!.click());
    await goTo(window.location.hash);
    expect(item("test-notice")).toBeNull();

    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(item("test-notice")).not.toBeNull();
  });

  it("moves the focus to the layer that shows when the setup comes or goes", async () => {
    const setup = () => <button data-testid="test-setup-button">Next</button>;
    await render(false, false, setup);
    await act(async () => item("test-setup-button")!.focus());

    await render(true, false, null);
    expect(document.activeElement).toBe(item("browser-primary-surface"));

    await render(false, false, setup);
    expect(document.activeElement).toBe(item("app-setup-layer"));

    await act(async () => item("app-settings-open")!.focus());
    await render(true, false, null);
    expect(document.activeElement).toBe(item("browser-primary-surface"));
  });

  it("keeps one tab row on every page, with the tabs of the page in it", async () => {
    await render();
    const tabLists = () =>
      [...container.querySelectorAll('[role="tablist"]')].map(
        (list) => list.getAttribute("aria-label"),
      );
    const row = () => item("app-tab-row")!;
    expect(row().contains(item("app-tab-swap"))).toBe(true);
    expect(item("app-page-back")).toBeNull();
    expect(item("app-settings-open")?.getAttribute("aria-pressed")).toBe(
      "false",
    );

    expect(item("app-page-title")).toBeNull();

    await goTo("#settings/sync");
    expect(container.querySelector("h1")?.textContent).toBe("(Settings)");
    expect(tabLists()).toEqual(["Settings sections"]);
    expect(row().contains(item("settings-tab-sync"))).toBe(true);
    expect(item("app-tab-swap")).toBeNull();
    expect(item("app-page-back")?.textContent).toBe("Home");
    expect(item("app-settings-open")?.getAttribute("aria-pressed")).toBe(
      "true",
    );

    await goTo("#diagnostics");
    expect(container.querySelector("h1")?.textContent).toBe("(Diagnostics)");
    expect(row().contains(item("test-diagnostics-tab"))).toBe(true);
    expect(item("settings-tab-sync")).toBeNull();
    expect(text(main())).toBe("diagnostics tools");
    expect(item("app-settings-open")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("shows the coin and the name of the node tabs, and names them for what they hold", async () => {
    window.history.replaceState(null, "", "#settings");
    await render();
    for (const [tab, label, name] of [
      ["bitcoin", "Bitcoin", "Bitcoin nodes"],
      ["monero", "Monero", "Monero nodes"],
    ]) {
      expect(item(`settings-tab-${tab}`)?.textContent).toBe(label);
      expect(item(`settings-tab-${tab}`)?.getAttribute("aria-label")).toBe(
        name,
      );
      expect(item(`settings-tab-${tab}`)?.querySelector("svg")).not.toBeNull();
    }
    expect(item("settings-tab-sync")?.textContent).toBe("Sync servers");
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs.at(-1)).toBe(item("settings-tab-engine"));
    expect(item("settings-tab-engine")?.textContent).toBe("Engine");
    expect(item("settings-tab-engine")?.querySelector("span[aria-hidden]")).not.toBeNull();
  });

  it.each(["#settings/monero", "#settings/engine"])(
    "goes back from Diagnostics to the Settings tab that opened it (%s), and from Settings to the Swap tab",
    async (settingsTab) => {
    window.history.replaceState(null, "", settingsTab);
    await render();
    await goTo("#diagnostics");
    expect(item("test-diagnostics-tab")?.textContent).toBe("Overview");
    expect(item("app-page-back")?.textContent).toBe("Settings");

    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe(settingsTab);
    expect(item("app-page-back")?.textContent).toBe("Home");

    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe("");
    expect(item("app-tab-swap")).not.toBeNull();
  },
  );

  it("names the Wallet tab and shows the wallet icon", async () => {
    await render();
    expect(item("app-tab-wallet")?.textContent).toBe("Wallet");
    expect(
      item("app-tab-wallet")?.querySelector(
        '[data-testid="AccountBalanceWalletOutlinedIcon"]',
      ),
    ).not.toBeNull();
  });

  it("shows the seed phrase as a page named in the header, and goes back to the Wallet tab", async () => {
    window.history.replaceState(null, "", "#wallet");
    await render();
    await goTo("#recovery");
    expect(text(main())).toBe("recovery tools");
    expect(item("app-page-recovery")).toBe(main());
    expect(
      [...container.querySelectorAll("h1")].map((h1) => h1.textContent),
    ).toEqual(["(Seed phrase)"]);
    expect(item("app-tab-row")?.textContent).not.toContain("Seed phrase");
    expect(item("app-tab-wallet")).toBeNull();
    expect(item("app-page-back")?.textContent).toBe("Wallet");
    expect(item("app-page-back")?.getAttribute("href")).toBe("#wallet");

    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe("#wallet");
    expect(text(main())).toBe("wallet tab tools");
  });

  it("opens the seed phrase on a reload with a wallet, and the Swap tab without one", async () => {
    window.history.replaceState(null, "", "#recovery");
    await render();
    expect(text(main())).toBe("recovery tools");
    expect(item("app-page-back")?.textContent).toBe("Wallet");

    await render(false);
    expect(text(item("browser-primary-surface"))).toBe("swap surface");
    expect(item("test-recovery")).toBeNull();
    expect(window.location.hash).toBe("");
  });

  it("goes back from Diagnostics to the Swap tab when it opened from elsewhere", async () => {
    window.history.replaceState(null, "", "#diagnostics");
    await render();
    expect(item("app-page-back")?.textContent).toBe("Home");

    await goTo("#history");
    await goTo("#diagnostics/sync");
    expect(item("app-page-back")?.textContent).toBe("Home");
    await act(async () => item("app-page-back")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe("");
  });

  it("shows a dot on Settings and on Appearance while a setup tip is open", async () => {
    await render(true, true);
    const settings = item("app-settings-open")!;
    expect(settings.getAttribute("aria-label")).toBe(
      "Settings, setup tips open",
    );
    expect(settings.querySelector('[data-testid="setup-tip-dot"]')).not.toBeNull();
    await act(async () => settings.click());
    await goTo(window.location.hash);
    const appearance = item("settings-tab-appearance")!;
    expect(appearance.getAttribute("aria-label")).toBe(
      "Appearance, setup tips open",
    );
    expect(
      appearance.querySelector('[data-testid="setup-tip-dot"]'),
    ).not.toBeNull();

    await render(true, false);
    expect(item("app-settings-open")!.getAttribute("aria-label")).toBe(
      "Settings",
    );
    expect(container.querySelector('[data-testid="setup-tip-dot"]')).toBeNull();
  });

  it("puts the Diagnostics section in the hash", async () => {
    window.history.replaceState(null, "", "#diagnostics");
    await render();
    await act(async () => item("test-diagnostics-tab")!.click());
    await goTo(window.location.hash);
    expect(window.location.hash).toBe("#diagnostics/storage");
    expect(item("test-diagnostics-tab")?.textContent).toBe("Storage");
  });

  it.each(["#settings/wallet", "#diagnostics/log"])(
    "goes to the Swap tab from %s with the Settings button and with the header",
    async (hash) => {
      window.history.replaceState(null, "", hash);
      await render();
      await act(async () => item("app-settings-open")!.click());
      await goTo(window.location.hash);
      expect(window.location.hash).toBe("");
      expect(text(item("browser-primary-surface"))).toBe(
        "swap surface",
      );

      await goTo(hash);
      expect(item("app-tab-swap")).toBeNull();
      expect(item("app-home")?.getAttribute("aria-label")).toBe(
        "Eigenwallet home",
      );
      await act(async () => item("app-home")!.click());
      await goTo(window.location.hash);
      expect(window.location.hash).toBe("");
      expect(item("app-tab-swap")).not.toBeNull();
    },
  );

  it("keeps the focus on a tab that opens a page, and moves it to the page otherwise", async () => {
    await render();
    await act(async () => item("app-tab-history")!.focus());
    await act(async () => item("app-tab-history")!.click());
    await goTo(window.location.hash);
    expect(text(main())).toBe("history tools");
    expect(document.activeElement).toBe(item("app-tab-history"));

    await act(async () => item("app-settings-open")!.click());
    await goTo(window.location.hash);
    expect(document.activeElement).toBe(main());
  });

  it("moves the focus from a tab to the page after the browser's Back", async () => {
    await render();
    await act(async () => item("app-tab-history")!.focus());
    await act(async () => item("app-tab-history")!.click());
    await goTo(window.location.hash);
    expect(document.activeElement).toBe(item("app-tab-history"));

    await goTo("");
    expect(item("app-tab-history")?.getAttribute("aria-selected")).toBe(
      "false",
    );
    expect(document.activeElement).toBe(main());
  });

  it("follows the browser's Back and Forward", async () => {
    await render();
    await act(async () => item("app-tab-history")!.click());
    await act(async () => item("app-tab-transactions")!.click());
    expect(text(main())).toBe("transaction tools");

    const traverse = (step: () => void, hash: string) =>
      act(
        () =>
          new Promise<void>((resolve) => {
            const arrived = () => {
              if (window.location.hash !== hash) return;
              window.removeEventListener("hashchange", arrived);
              resolve();
            };
            window.addEventListener("hashchange", arrived);
            step();
          }),
      );
    await traverse(() => window.history.back(), "#history");
    expect(text(main())).toBe("history tools");

    await traverse(() => window.history.forward(), "#transactions");
    expect(text(main())).toBe("transaction tools");
  });

  it("leaves the hash alone on a click on a disabled wallet tab", async () => {
    await render(false);
    await act(async () => item("app-tab-history")!.click());
    expect(window.location.hash).toBe("");
    expect(text(item("browser-primary-surface"))).toBe("swap surface");
  });

  it("keeps in the URL only the hash of the page that shows", async () => {
    window.history.replaceState(null, "", "#history");
    await render(false);
    expect(text(item("browser-primary-surface"))).toBe("swap surface");
    expect(window.location.href.endsWith("/")).toBe(true);

    for (const hash of ["#unknown", "#settings/unknown", "#"]) {
      await goTo(hash);
      expect(window.location.href.endsWith("/")).toBe(true);
    }

    await goTo("#settings");
    expect(window.location.hash).toBe("#settings/appearance");
    await goTo("#diagnostics");
    expect(window.location.hash).toBe("#diagnostics/overview");
  });

  it.each(["#settings", "#diagnostics"])(
    "names the page in the URL each time %s opens again",
    async (hash) => {
      window.history.replaceState(null, "", hash);
      await render();
      const named = window.location.hash;
      expect(named).not.toBe(hash);

      await goTo(hash);
      expect(window.location.hash).toBe(named);
    },
  );

  it("opens the Settings tab of the hash", async () => {
    window.history.replaceState(null, "", "#settings/monero");
    await render();
    expect(item("settings-tab-monero")?.getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(text(main())).toContain("monero tools");
    expect(text(main())).not.toContain("bitcoin tools");
  });

  it("shows only the section of a clicked Settings tab, and puts the tab in the hash", async () => {
    window.history.replaceState(null, "", "#settings/wallet");
    await render(false);
    const sections = {
      appearance: "appearance tools",
      bitcoin: "bitcoin tools",
      monero: "monero tools",
      sync: "sync tools",
      swap: "swap tools",
      sites: "site tools",
      wallet: "wallet tools",
      engine: "engine tools",
    };

    for (const [tab, tools] of Object.entries(sections)) {
      await act(async () => item(`settings-tab-${tab}`)!.click());
      await goTo(window.location.hash);
      expect(window.location.hash).toBe(`#settings/${tab}`);
      const others = Object.values(sections).filter((other) => other !== tools);
      expect(text(main())).toContain(tools);
      for (const other of others)
        expect(text(main())).not.toContain(other);
    }
  });

  it.each([
    ["#history", "tab-history", "History"],
    ["#settings/engine", "tab-settings-engine", null],
  ])(
    "links the selected tab of %s to the page as its panel",
    async (hash, tabId, heading) => {
      window.history.replaceState(null, "", hash);
      await render();
      const tab = document.getElementById(tabId)!;
      expect(tab.getAttribute("aria-selected")).toBe("true");
      const panel = document.getElementById(tab.getAttribute("aria-controls")!);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(tabId);
      expect(main()?.contains(panel!)).toBe(true);
      expect(main()?.querySelector("h1")?.textContent ?? null).toBe(heading);
    },
  );

  it("names the tablists, the engine's state on its tab, and presses Settings", async () => {
    window.history.replaceState(null, "", "#settings/engine");
    await render();
    expect(
      [...container.querySelectorAll('[role="tablist"]')].map((list) =>
        list.getAttribute("aria-label"),
      ),
    ).toEqual(["Settings sections"]);
    expect(item("settings-tab-engine")?.getAttribute("aria-label")).toBe(
      "Engine, running",
    );
    expect(item("app-settings-open")?.getAttribute("aria-pressed")).toBe(
      "true",
    );

    await goTo("");
    expect(
      [...container.querySelectorAll('[role="tablist"]')].map((list) =>
        list.getAttribute("aria-label"),
      ),
    ).toEqual(["Pages"]);
  });
});
