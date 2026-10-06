// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PersistentStorageNotice from "./PersistentStorageNotice";

const enqueueSnackbar = vi.fn();
vi.mock("notistack", () => ({ useSnackbar: () => ({ enqueueSnackbar }) }));

vi.mock("gui-shared/components", () => ({
  PromiseInvokeButton: ({
    onInvoke,
    children,
  }: {
    onInvoke: () => Promise<void>;
    children: React.ReactNode;
  }) => <button onClick={() => void onInvoke()}>{children}</button>,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(storage: object | undefined) {
  vi.stubGlobal("navigator", { storage });
  await act(async () => root.render(<PersistentStorageNotice />));
}

function buttonNamed(scope: ParentNode, name: string) {
  return Array.from(scope.querySelectorAll("button")).find(
    (button) => button.textContent === name,
  );
}

async function request() {
  const button = buttonNamed(container, "Protect");
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

async function tryAgain() {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[data-testid="storage-protection-learn-more"]',
      )!
      .click(),
  );
  const dialog = document.querySelector('[role="dialog"]')!;
  await act(async () => buttonNamed(dialog, "Try again")!.click());
}

describe("optional storage protection", () => {
  it("only requests protection after a click, reports a silent denial, and allows dismissal", async () => {
    const persist = vi.fn().mockResolvedValue(false);
    await render({ persisted: vi.fn().mockResolvedValue(false), persist });
    expect(persist).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Storage not protected");
    await request();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(
      "Browser did not enable protection",
    );
    expect(buttonNamed(container, "Protect")).toBeUndefined();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
        .click(),
    );
    expect(container.textContent).toBe("");
  });

  it("explains unavailable persistence without offering a request button", async () => {
    await render(undefined);
    expect(container.textContent).toContain(
      "This browser cannot protect storage",
    );
    expect(buttonNamed(container, "Protect")).toBeUndefined();
  });

  it("reports a request exception and supports a successful retry", async () => {
    const persist = vi
      .fn()
      .mockRejectedValueOnce(new Error("Storage disabled"))
      .mockResolvedValueOnce(true);
    await render({ persisted: vi.fn().mockResolvedValue(false), persist });
    await request();
    expect(container.textContent).toContain("Could not enable protection");
    await tryAgain();
    expect(persist).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("");
    expect(enqueueSnackbar).toHaveBeenCalledWith(
      "Storage protection enabled",
      expect.objectContaining({ variant: "success" }),
    );
  });

  it("reports a failed background check without prompting automatically", async () => {
    const persist = vi.fn();
    await render({
      persisted: vi.fn().mockRejectedValue(new Error("Check failed")),
      persist,
    });
    expect(container.textContent).toContain(
      "Could not check storage protection",
    );
    expect(persist).not.toHaveBeenCalled();
  });

  it("does not show a notice or request when protection is already granted", async () => {
    const persist = vi.fn();
    await render({ persisted: vi.fn().mockResolvedValue(true), persist });
    expect(container.textContent).toBe("");
    expect(persist).not.toHaveBeenCalled();
  });

  it("keeps the browser instructions in a dialog that Learn more opens", async () => {
    await render({
      persisted: vi.fn().mockResolvedValue(false),
      persist: vi.fn().mockResolvedValue(false),
    });
    await request();
    expect(container.textContent).not.toContain(
      "Store Data in Persistent Storage",
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const learnMore = container.querySelector<HTMLButtonElement>(
      '[data-testid="storage-protection-learn-more"]',
    );
    expect(learnMore?.getAttribute("aria-haspopup")).toBe("dialog");
    await act(async () => learnMore!.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(
      document.getElementById(dialog!.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Storage protection in your browser");
    expect(
      dialog!.querySelector(
        'a[href="https://support.apple.com/guide/iphone/iphea86e5236/ios"]',
      ),
    ).not.toBeNull();
    expect(
      dialog!.querySelector('a[href="https://support.apple.com/en-us/104996"]'),
    ).not.toBeNull();
    expect(dialog!.textContent).toContain("Store Data in Persistent Storage");
    expect(dialog!.textContent).toContain(
      "Chrome and Edge decide automatically",
    );

    const done = Array.from(dialog!.querySelectorAll("button")).find(
      (button) => button.textContent === "Done",
    );
    await act(async () => done!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("offers Learn more where the browser cannot request protection", async () => {
    await render(undefined);
    expect(
      container.querySelector('[data-testid="storage-protection-learn-more"]'),
    ).not.toBeNull();
  });
});
