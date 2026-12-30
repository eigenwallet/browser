// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import AddWebsiteDialog from "./AddWebsiteDialog";
import { setWebsiteAccess } from "./websiteAccess";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>();
  return {
    addListener: (listener: (...args: T) => void) => listeners.add(listener),
    removeListener: (listener: (...args: T) => void) => listeners.delete(listener),
    fire: (...args: T) => listeners.forEach((listener) => listener(...args)),
    listeners,
  };
}

function stubExtension({
  sendMessage = vi.fn(async () => ({ ok: true })),
  request = vi.fn(async () => true),
}: {
  sendMessage?: ReturnType<typeof vi.fn>;
  request?: ReturnType<typeof vi.fn>;
} = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const tabs = {
    onCreated: event<[]>(),
    onRemoved: event<[number]>(),
    onUpdated: event<[number, object]>(),
  };
  const onChanged = event<[object, string]>();
  vi.stubGlobal("browser", {
    tabs,
    storage: { onChanged },
    runtime: { sendMessage },
    permissions: { request },
  });
  return { sendMessage, request, tabs, onChanged };
}

it("requests host permission before enabling a non-standard site, and skips it otherwise", async () => {
  const { sendMessage, request } = stubExtension();
  await setWebsiteAccess(
    { origin: "https://swap.test:8443", standard: false },
    true,
  );
  expect(request).toHaveBeenCalledWith({ origins: ["https://swap.test/*"] });
  expect(sendMessage).toHaveBeenCalledWith({
    type: "moksha-set-site",
    origin: "https://swap.test:8443",
    enabled: true,
  });

  request.mockClear();
  sendMessage.mockClear();
  request.mockResolvedValueOnce(false);
  await expect(
    setWebsiteAccess({ origin: "https://denied.test", standard: false }, true),
  ).rejects.toThrow("Firefox did not give the extension access");
  expect(sendMessage).not.toHaveBeenCalled();

  request.mockClear();
  await setWebsiteAccess(
    { origin: "https://standard.test", standard: true },
    true,
  );
  await setWebsiteAccess(
    { origin: "https://swap.test:8443", standard: false },
    false,
  );
  expect(request).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

it("picks an open tab, clears a denied-permission error on back, and closes on enable", async () => {
  const openTabs = [
    {
      origin: "https://already.test",
      title: "Already",
      tabs: 1,
      enabled: true,
      standard: true,
    },
    {
      origin: "https://swap.test",
      title: "Swap desk",
      tabs: 2,
      enabled: false,
      standard: false,
    },
  ];
  const sendMessage = vi.fn(async (message: { type: string }) =>
    message.type === "moksha-list-open-tabs" ? openTabs : { ok: true },
  );
  const request = vi.fn(async () => false);
  stubExtension({ sendMessage, request });
  const onClose = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={onClose} />));
    const title = () => document.body.querySelector('[role="dialog"] h2');
    expect(document.activeElement).toBe(title());
    expect(title()?.textContent).toBe("Add a website from an open tab");
    const items = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        '[data-testid="open-tab-site"]',
      ),
    );
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute("aria-disabled")).toBe("true");
    expect(items[0].textContent).toContain("Already enabled");
    expect(items[1].textContent).toContain("Tab: Swap desk and 1 more tab");

    await act(async () => items[1].click());
    expect(
      document.body.querySelector('[data-testid="add-website-origin"]')
        ?.textContent,
    ).toBe("https://swap.test");
    expect(document.activeElement).toBe(title());
    expect(title()?.textContent).toBe("Enable this website?");

    await act(async () =>
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="add-website-enable"]')!
        .click(),
    );
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain("Firefox did not give the extension access");
    expect(onClose).not.toHaveBeenCalled();

    const cancel = () =>
      Array.from(document.body.querySelectorAll("button")).find(
        (button) => button.textContent === "Cancel",
      )!;
    await act(async () => cancel().click());
    expect(document.body.querySelector('[role="alert"]')).toBeNull();

    const retryItem = document.body.querySelectorAll<HTMLButtonElement>(
      '[data-testid="open-tab-site"]',
    )[1];
    await act(async () => retryItem.click());
    request.mockResolvedValueOnce(true);
    await act(async () =>
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="add-website-enable"]')!
        .click(),
    );
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-set-site",
      origin: "https://swap.test",
      enabled: true,
    });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it("reports an unanswered request for open tabs", async () => {
  stubExtension({ sendMessage: vi.fn(async () => undefined) });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not load open tabs",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("updates open tabs and drops a choice that closed or was enabled elsewhere", async () => {
  const site = {
    origin: "https://swap.test",
    title: "Desk",
    enabled: false,
    tabs: 2,
    standard: false,
  };
  const sendMessage = vi.fn(async () => [site]);
  const { tabs, onChanged } = stubExtension({ sendMessage });
  const root = createRoot(document.createElement("div"));
  const row = () => document.querySelector<HTMLElement>('[data-testid="open-tab-site"]');
  const confirm = () => document.querySelector('[data-testid="add-website-enable"]');
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    expect(row()?.textContent).toContain("1 more tab");
    await act(async () => {
      tabs.onUpdated.fire(1, { mutedInfo: {} });
      onChanged.fire({ unrelated: {} }, "local");
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    sendMessage.mockResolvedValueOnce([{ ...site, tabs: 1 }]);
    await act(async () => tabs.onRemoved.fire(2));
    expect(row()?.textContent).not.toContain("1 more tab");
    await act(async () => row()!.click());
    expect(confirm()).not.toBeNull();
    sendMessage.mockResolvedValueOnce([{ ...site, enabled: true }]);
    await act(async () => onChanged.fire({}, "session"));
    expect(confirm()).toBeNull();
    expect(row()?.textContent).toContain("Already enabled");

    await act(async () => onChanged.fire({ "moksha-disabled-sites": [] }, "local"));
    await act(async () => row()!.click());
    expect(confirm()).not.toBeNull();
    let finish!: () => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve([]);
    }));
    await act(async () => tabs.onRemoved.fire(1));
    expect(confirm()?.hasAttribute("disabled")).toBe(true);
    await act(async () => finish());
    expect(confirm()).toBeNull();
    expect(row()).toBeNull();
    await act(async () => tabs.onCreated.fire());
    expect(row()?.textContent).toContain("Desk");
  } finally {
    await act(async () => root.unmount());
  }
  for (const change of [...Object.values(tabs), onChanged])
    expect(change.listeners.size).toBe(0);
});

it("discards a stale open tab reply after a navigation", async () => {
  let finish!: (value: unknown) => void;
  const slow = new Promise((resolve) => {
    finish = resolve;
  });
  const sendMessage = vi.fn().mockResolvedValue([]).mockReturnValueOnce(slow);
  const { tabs } = stubExtension({ sendMessage });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    await act(async () => {
      tabs.onUpdated.fire(1, { url: "about:blank" });
      for (let i = 0; i < 1000; i++)
        tabs.onUpdated.fire(2, { title: String(i) });
    });
    await act(async () => finish(undefined));
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("No website is open");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the error of an enable that saved the grant and then failed", async () => {
  const site = {
    origin: "https://swap.test",
    title: "Desk",
    enabled: false,
    tabs: 1,
    standard: true,
  };
  let enabled = false;
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === "moksha-list-open-tabs") return [{ ...site, enabled }];
    enabled = true;
    return undefined;
  });
  stubExtension({ sendMessage });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="open-tab-site"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="add-website-enable"]')!.click(),
    );
    expect(document.body.textContent).toContain("Already enabled");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "The wallet did not answer",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("lets a choice through while another tab changes its address on one site", async () => {
  const site = {
    origin: "https://swap.test",
    title: "Desk",
    enabled: false,
    tabs: 1,
    standard: true,
  };
  const replies: ((value: unknown) => void)[] = [];
  const sendMessage = vi.fn(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  const { tabs } = stubExtension({ sendMessage });
  const root = createRoot(document.createElement("div"));
  const confirm = () => document.querySelector('[data-testid="add-website-enable"]');
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    await act(async () => tabs.onUpdated.fire(7, { url: "https://busy.test/#0" }));
    await act(async () => replies.shift()!([site]));
    await act(async () => replies.shift()!([site]));
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="open-tab-site"]')!.click(),
    );
    expect(confirm()?.hasAttribute("disabled")).toBe(false);
    for (let i = 1; i < 4; i++) {
      await act(async () =>
        tabs.onUpdated.fire(7, { url: `https://busy.test/#${i}` }),
      );
      expect(confirm()?.hasAttribute("disabled")).toBe(false);
      await act(async () =>
        tabs.onUpdated.fire(7, { url: `https://busy.test/#${i}b` }),
      );
      await act(async () => replies.shift()!([site]));
    }
    expect(confirm()?.hasAttribute("disabled")).toBe(false);
    await act(async () =>
      tabs.onUpdated.fire(7, { url: "blob:https://busy.test/1" }),
    );
    expect(confirm()?.hasAttribute("disabled")).toBe(true);
    await act(async () => replies.shift()!([site]));
    await act(async () => replies.shift()!([site]));
    await act(async () => tabs.onUpdated.fire(7, { url: "about:blank" }));
    await act(async () => tabs.onUpdated.fire(7, { url: "data:text/plain,a" }));
    expect(confirm()?.hasAttribute("disabled")).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("drops a refused permission when the site is enabled elsewhere", async () => {
  const site = {
    origin: "https://swap.test",
    title: "Desk",
    enabled: false,
    tabs: 1,
    standard: false,
  };
  const sendMessage = vi.fn(async () => [site]);
  const { onChanged } = stubExtension({
    sendMessage,
    request: vi.fn(async () => false),
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<AddWebsiteDialog onClose={vi.fn()} />));
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="open-tab-site"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="add-website-enable"]')!.click(),
    );
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    sendMessage.mockResolvedValue([{ ...site, enabled: true }]);
    await act(async () => onChanged.fire({}, "session"));
    expect(document.body.textContent).toContain("Already enabled");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
