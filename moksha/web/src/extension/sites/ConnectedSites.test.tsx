// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ConnectedSites from "./ConnectedSites";

const origins = ["https://active.test", "https://other.test"];
const sites = [
  {
    origin: origins[0],
    enabled: true,
    privateWindow: false,
    standard: true,
    unreachedTabs: 0,
  },
  {
    origin: origins[0],
    enabled: true,
    privateWindow: true,
    standard: true,
    unreachedTabs: 0,
  },
  {
    origin: origins[1],
    enabled: true,
    privateWindow: false,
    standard: true,
    unreachedTabs: 0,
  },
];
afterEach(() => vi.unstubAllGlobals());

function sitesPort() {
  let listening = true;
  const ports: {
    port: { disconnect: ReturnType<typeof vi.fn> };
    message: (() => void)[];
    closed: (() => void)[];
  }[] = [];
  const connect = vi.fn(() => {
    const message: (() => void)[] = [];
    const closed: (() => void)[] = [];
    const port = {
      onMessage: { addListener: (fn: () => void) => message.push(fn) },
      onDisconnect: { addListener: (fn: () => void) => closed.push(fn) },
      disconnect: vi.fn(),
    };
    ports.push({ port, message, closed });
    const answered = listening;
    void Promise.resolve().then(() =>
      (answered ? message : closed).forEach((fn) => fn()),
    );
    return port;
  });
  const last = () => ports[ports.length - 1];
  return {
    connect,
    port: () => last().port,
    tell: () => last().message.forEach((fn) => fn()),
    stop: () => {
      listening = false;
      last().closed.forEach((fn) => fn());
    },
    listen: () => (listening = true),
  };
}

it("changes the default separately from access permissions in the current window scope", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sendMessage = vi.fn(async () => sites);
  const onDefault = vi.fn();
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: { sendMessage, connect: sitesPort().connect },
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

it("shows a site as enabled, with the error, when its change failed after it was stored", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let listed = [{ ...sites[2], enabled: false }];
  let changed!: (changes: unknown, area: string) => void;
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === "moksha-list-sites") return listed;
    listed = [sites[2]];
    changed({}, "session");
    await new Promise((resolve) => setTimeout(resolve));
    throw new Error("Firefox did not register the content script.");
  });
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: { sendMessage, connect: sitesPort().connect },
    storage: {
      onChanged: {
        addListener: (listener: typeof changed) => (changed = listener),
        removeListener: vi.fn(),
      },
    },
  });
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={vi.fn()} />,
      ),
    );
    const toggle = () =>
      element.querySelector<HTMLInputElement>(
        `input[aria-label="Enable ${origins[1]}"]`,
      )!;
    expect(toggle().checked).toBe(false);
    await act(async () => {
      toggle().click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(toggle().checked).toBe(true);
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "did not register the content script",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("asks the person to reload the open tabs of a site that the widget did not reach", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let listed = [{ ...sites[2], unreachedTabs: 1 }];
  const sitesChanged = sitesPort();
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: {
      sendMessage: vi.fn(async () => listed),
      connect: sitesChanged.connect,
    },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const element = document.createElement("div");
  const root = createRoot(element);
  const note = () => element.querySelector('[role="status"]')?.textContent;
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={vi.fn()} />,
      ),
    );
    expect(note()).toContain("Reload");
    expect(sitesChanged.connect).toHaveBeenCalledWith({ name: "moksha-sites" });
    listed = [sites[2]];
    await act(async () => sitesChanged.tell());
    expect(note()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
  expect(sitesChanged.port().disconnect).toHaveBeenCalledOnce();
});

it("connects again after the background page restarts, and shows when it does not answer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let listed = [{ ...sites[2], unreachedTabs: 1 }];
  const background = sitesPort();
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: {
      sendMessage: vi.fn(async () => listed),
      connect: background.connect,
    },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const element = document.createElement("div");
  const root = createRoot(element);
  const cards = () =>
    element.querySelectorAll('[data-testid="swap-site-card"]').length;
  const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={vi.fn()} />,
      ),
    );
    expect(element.textContent).toContain("Reload the open tab");
    listed = [sites[2]];
    await act(async () => background.stop());
    expect(cards()).toBe(0);
    expect(element.textContent).toContain("Loading swap sites");
    await after(250);
    expect(background.connect).toHaveBeenCalledTimes(2);
    expect(cards()).toBe(0);
    background.listen();
    await after(250);
    expect(background.connect).toHaveBeenCalledTimes(3);
    expect(cards()).toBe(1);
    expect(element.textContent).not.toContain("Reload the open tab");

    await act(async () => background.stop());
    await after(15_000);
    const tries = background.connect.mock.calls.length;
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "background page does not answer",
    );
    expect(cards()).toBe(0);
    await after(1_000);
    expect(background.connect).toHaveBeenCalledTimes(tries);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("lists each site as a row with its kind, its window and a button that opens it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const listed = [
    ...sites,
    {
      origin: "https://added.test:8443",
      enabled: false,
      privateWindow: false,
      standard: false,
      unreachedTabs: 0,
    },
  ];
  let opened = true;
  const sendMessage = vi.fn(async (message: { type: string }) =>
    message.type === "moksha-open-site" ? { ok: opened } : listed,
  );
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: { sendMessage, connect: sitesPort().connect },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={vi.fn()} />,
      ),
    );
    expect(element.textContent).toContain(
      "These sites have permission to offer you swaps.",
    );
    const rows = [
      ...element.querySelectorAll<HTMLElement>('[data-testid="swap-site-card"]'),
    ];
    expect(rows.map((row) => row.querySelector("td:nth-child(2)")?.textContent)).toEqual([
      "https://active.testBuilt in · Normal windows",
      "https://active.testBuilt in · Private windows",
      "https://other.testBuilt in",
      "https://added.test:8443Added",
    ]);
    const calls = sendMessage.mock.calls.length;
    await act(async () => {
      const open = element.querySelector<HTMLElement>(
        'button[aria-label="Open https://active.test in a private window"]',
      )!;
      open.click();
      open.click();
    });
    expect(sendMessage).toHaveBeenCalledTimes(calls + 1);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://active.test",
      privateWindow: true,
    });
    opened = false;
    await act(async () =>
      element
        .querySelector<HTMLElement>(
          'button[aria-label="Open https://added.test:8443"]',
        )!
        .click(),
    );
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://added.test:8443",
      privateWindow: false,
    });
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      "The extension did not open this website",
    );
    expect(
      element.querySelector<HTMLInputElement>(
        'input[aria-label="Use https://added.test:8443 by default"]',
      )?.disabled,
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("says when no site is known, and still offers to add one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: {
      sendMessage: vi.fn(async () => []),
      connect: sitesPort().connect,
    },
    tabs: { query: vi.fn(async () => []) },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ConnectedSites defaultOrigin={origins[0]} onDefault={vi.fn()} />,
      ),
    );
    expect(element.textContent).toContain("No swap sites are known yet.");
    expect(element.querySelector("table")).toBeNull();
    const add = element.querySelector<HTMLElement>('[data-testid="add-swap-site"]')!;
    expect(add.textContent).toBe("Add a website from an open tab");
    await act(async () => add.click());
    expect(
      document.querySelector('[data-testid="add-website-dialog"]'),
    ).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
