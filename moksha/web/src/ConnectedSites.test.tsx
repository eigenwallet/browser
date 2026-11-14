// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ConnectedSites from "./ConnectedSites";
import {
  connectedSiteSnapshot,
  websiteConnected,
} from "./extensionConnections";

const origins = ["https://active.test", "https://other.test"];
const sites = [
  {
    origin: origins[0],
    url: origins[0] + "/",
    enabled: true,
    privateWindow: false,
    standard: true,
  },
  {
    origin: origins[0],
    url: origins[0] + "/",
    enabled: true,
    privateWindow: true,
    standard: true,
  },
  {
    origin: origins[1],
    url: origins[1] + "/",
    enabled: true,
    privateWindow: false,
    standard: true,
  },
];
afterEach(() => vi.unstubAllGlobals());

it("changes the default separately from access permissions in the current window scope", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sendMessage = vi.fn(async () => sites);
  const onDefault = vi.fn();
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: { sendMessage },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={onDefault} />,
      ),
    );
    expect(
      element.querySelectorAll('[data-testid="swap-site-card"]'),
    ).toHaveLength(3);
    const radio = (origin: string, index: number) =>
      element.querySelectorAll<HTMLInputElement>(
        `input[type="radio"][aria-label="Use ${origin} by default"]`,
      )[index];
    expect(radio(origins[0], 0).checked).toBe(true);
    expect(radio(origins[0], 1).disabled).toBe(true);
    expect(radio(origins[1], 0).checked).toBe(false);
    await act(async () => radio(origins[1], 0).click());
    expect(onDefault).toHaveBeenCalledWith(origins[1]);
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "moksha-set-site" }),
    );
    const toggle = element.querySelector<HTMLInputElement>(
      `input[aria-label="Enable ${origins[0]}"]`,
    )!;
    await act(async () => toggle.click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-set-site",
      origin: origins[0],
      privateWindow: false,
      enabled: false,
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("retains duplicate live connections until the final port disconnects", () => {
  const first = websiteConnected(origins[0], false);
  const second = websiteConnected(origins[0], false);
  const privateSite = websiteConnected(origins[0], true);
  try {
    expect(connectedSiteSnapshot()).toHaveLength(2);
    first();
    expect(connectedSiteSnapshot()).toHaveLength(2);
    second();
    expect(connectedSiteSnapshot()).toEqual([
      { origin: origins[0], privateWindow: true },
    ]);
  } finally {
    first();
    second();
    privateSite();
  }
  expect(connectedSiteSnapshot()).toEqual([]);
});
