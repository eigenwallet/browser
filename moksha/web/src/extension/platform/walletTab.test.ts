import { afterEach, expect, it, vi } from "vitest";
import { openMokshaSwaps } from "./walletTab";

const WALLET = "moz-extension://wallet/index.html";

function stubTabs(open: { id: number; windowId: number; url: string }[]) {
  const tabs = {
    query: vi.fn(async () => open),
    create: vi.fn(async ({ url }: { url: string }) => ({
      id: 9,
      windowId: 1,
      url,
    })),
    update: vi.fn(async () => ({})),
  };
  vi.stubGlobal("browser", {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
    },
    tabs,
    windows: { update: vi.fn(async () => ({})) },
  });
  return tabs;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("leads the extension tab from another tab of the page to the Swap tab", async () => {
  const tabs = stubTabs([{ id: 3, windowId: 1, url: `${WALLET}#settings` }]);
  await openMokshaSwaps();
  expect(tabs.update).toHaveBeenCalledWith(3, { active: true });
  expect(tabs.update).toHaveBeenCalledWith(3, { url: `${WALLET}#` });
});

it("does not load an extension tab again that is already on the Swap tab", async () => {
  const tabs = stubTabs([{ id: 3, windowId: 1, url: WALLET }]);
  await openMokshaSwaps();
  expect(tabs.update.mock.calls).toEqual([[3, { active: true }]]);
});

it("opens a new extension tab on the Swap tab", async () => {
  const tabs = stubTabs([]);
  await openMokshaSwaps();
  expect(tabs.create).toHaveBeenCalledWith({ url: WALLET, active: true });
  expect(tabs.update.mock.calls).toEqual([[9, { active: true }]]);
});
