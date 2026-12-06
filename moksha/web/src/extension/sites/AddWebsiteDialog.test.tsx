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

function stubExtension({
  sendMessage = vi.fn(async () => ({ ok: true })),
  request = vi.fn(async () => true),
}: {
  sendMessage?: ReturnType<typeof vi.fn>;
  request?: ReturnType<typeof vi.fn>;
} = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    runtime: { sendMessage },
    permissions: { request },
  });
  return { sendMessage, request };
}

it("requests host permission before enabling a non-standard site, and skips it otherwise", async () => {
  const { sendMessage, request } = stubExtension();
  await setWebsiteAccess(
    { origin: "https://swap.test:8443", privateWindow: false, standard: false },
    true,
  );
  expect(request).toHaveBeenCalledWith({ origins: ["https://swap.test/*"] });
  expect(sendMessage).toHaveBeenCalledWith({
    type: "moksha-set-site",
    origin: "https://swap.test:8443",
    privateWindow: false,
    enabled: true,
  });

  request.mockClear();
  sendMessage.mockClear();
  request.mockResolvedValueOnce(false);
  await expect(
    setWebsiteAccess(
      { origin: "https://denied.test", privateWindow: false, standard: false },
      true,
    ),
  ).rejects.toThrow("Firefox did not give the extension access");
  expect(sendMessage).not.toHaveBeenCalled();

  request.mockClear();
  await setWebsiteAccess(
    { origin: "https://standard.test", privateWindow: true, standard: true },
    true,
  );
  await setWebsiteAccess(
    { origin: "https://swap.test:8443", privateWindow: false, standard: false },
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
    await act(async () =>
      root.render(<AddWebsiteDialog privateWindow={false} onClose={onClose} />),
    );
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
      privateWindow: false,
      enabled: true,
    });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
