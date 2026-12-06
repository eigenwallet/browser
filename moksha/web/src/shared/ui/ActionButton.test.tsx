// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SnackbarProvider } from "notistack";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type EngineState } from "@/engine-client/useEngine";
import ActionButton from "./ActionButton";
import { EngineButton } from "./takerCommonViews";

let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactNode) {
  const root = createRoot(container);
  await act(async () =>
    root.render(<SnackbarProvider>{element}</SnackbarProvider>),
  );
  const button = container.querySelector("button")!;
  return {
    button,
    click: () => act(async () => button.click()),
    unmount: () => act(async () => root.unmount()),
  };
}

it("ignores clicks but keeps the focus while the action runs, and passes its result on", async () => {
  let finish!: (value: string) => void;
  const onInvoke = vi.fn(
    () => new Promise<string>((resolve) => (finish = resolve)),
  );
  const onSuccess = vi.fn();
  const page = await mount(
    <ActionButton onInvoke={onInvoke} onSuccess={onSuccess}>
      Run
    </ActionButton>,
  );
  try {
    await act(async () => page.button.focus());
    await page.click();
    expect(onInvoke).toHaveBeenCalledOnce();
    expect(page.button.getAttribute("aria-disabled")).toBe("true");
    expect(page.button.disabled).toBe(false);
    expect(document.activeElement).toBe(page.button);
    expect(page.button.querySelector('[role="progressbar"]')).not.toBeNull();
    await page.click();
    expect(onInvoke).toHaveBeenCalledOnce();

    await act(async () => finish("done"));
    expect(onSuccess).toHaveBeenCalledWith("done");
    expect(page.button.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(page.button);
    expect(page.button.querySelector('[role="progressbar"]')).toBeNull();
  } finally {
    await page.unmount();
  }
});

it("ignores clicks without a spinner while it runs when the view shows the progress", async () => {
  let finish!: () => void;
  const page = await mount(
    <ActionButton
      showProgress={false}
      onInvoke={() => new Promise<void>((resolve) => (finish = resolve))}
    >
      Run
    </ActionButton>,
  );
  try {
    await page.click();
    expect(page.button.getAttribute("aria-disabled")).toBe("true");
    expect(page.button.querySelector('[role="progressbar"]')).toBeNull();

    await act(async () => finish());
    expect(page.button.hasAttribute("aria-disabled")).toBe(false);
  } finally {
    await page.unmount();
  }
});

it.each([true, false])(
  "puts a failure in a snackbar only when asked (%s)",
  async (displayErrorSnackbar) => {
    const page = await mount(
      <ActionButton
        displayErrorSnackbar={displayErrorSnackbar}
        onInvoke={async () => {
          throw new Error("The engine stopped");
        }}
      >
        Run
      </ActionButton>,
    );
    try {
      await page.click();
      expect(page.button.hasAttribute("aria-disabled")).toBe(false);
      expect(document.body.textContent?.includes("The engine stopped")).toBe(
        displayErrorSnackbar,
      );
    } finally {
      await page.unmount();
    }
  },
);

it("keeps the progress of the surrounding view", async () => {
  const page = await mount(
    <ActionButton loading onInvoke={async () => undefined}>
      Run
    </ActionButton>,
  );
  try {
    expect(page.button.getAttribute("aria-disabled")).toBe("true");
    expect(page.button.querySelector('[role="progressbar"]')).not.toBeNull();
  } finally {
    await page.unmount();
  }
});

it("names its disabled reason and never runs while it has one", async () => {
  const onInvoke = vi.fn(async () => undefined);
  const page = await mount(
    <ActionButton disabledReason="Open a wallet first" onInvoke={onInvoke}>
      Run
    </ActionButton>,
  );
  try {
    await page.click();
    expect(onInvoke).not.toHaveBeenCalled();
    expect(page.button.getAttribute("aria-disabled")).toBe("true");
    const reason = document.getElementById(
      page.button.getAttribute("aria-describedby")!,
    );
    expect(reason?.textContent).toBe("Open a wallet first");
  } finally {
    await page.unmount();
  }
});

it("is natively disabled when its caller disables it", async () => {
  const page = await mount(
    <ActionButton disabled onInvoke={async () => undefined}>
      Run
    </ActionButton>,
  );
  try {
    expect(page.button.disabled).toBe(true);
  } finally {
    await page.unmount();
  }
});

it("announces its busy status while the action runs", async () => {
  let finish!: () => void;
  const page = await mount(
    <ActionButton
      busyStatus="Reading the seed phrase"
      onInvoke={() => new Promise<void>((resolve) => (finish = resolve))}
    >
      Run
    </ActionButton>,
  );
  const status = () => container.querySelector('[role="status"]')?.textContent;
  try {
    expect(status()).toBe("");
    await page.click();
    expect(status()).toBe("Reading the seed phrase");
    await act(async () => finish());
    expect(status()).toBe("");
  } finally {
    await page.unmount();
  }
});

function activateTwice(button: HTMLButtonElement, kind: "clicks" | "keys") {
  if (kind === "clicks") {
    button.click();
    button.click();
    return;
  }
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  button.click();
  button.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
  button.click();
}

it.each(["clicks", "keys"] as const)(
  "runs the action once for two activations in one task (%s)",
  async (kind) => {
    let finish!: () => void;
    const onInvoke = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const page = await mount(<ActionButton onInvoke={onInvoke}>Run</ActionButton>);
    try {
      await act(async () => activateTwice(page.button, kind));
      await act(async () => finish());
      await act(async () => finish());
      expect(onInvoke).toHaveBeenCalledOnce();
    } finally {
      await page.unmount();
    }
  },
);

it("runs an engine command once for two activations in one task", async () => {
  let finish!: () => void;
  const run = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const engine = {
    walletOpen: true,
    activeWalletOperation: null,
    lifecycle: { phase: "running" },
    run,
  } as unknown as EngineState;
  const page = await mount(
    <EngineButton
      engine={engine}
      testId="refresh"
      command={() => ({ cmd: "get_balance" }) as never}
    >
      Refresh
    </EngineButton>,
  );
  try {
    await act(async () => activateTwice(page.button, "clicks"));
    await act(async () => finish());
    await act(async () => finish());
    expect(run).toHaveBeenCalledOnce();
  } finally {
    await page.unmount();
  }
});
