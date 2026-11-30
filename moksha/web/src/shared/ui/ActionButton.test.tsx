// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SnackbarProvider } from "notistack";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ActionButton from "./ActionButton";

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

it("is disabled while the action runs and passes its result on", async () => {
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
    await page.click();
    expect(onInvoke).toHaveBeenCalledOnce();
    expect(page.button.disabled).toBe(true);
    expect(page.button.querySelector('[role="progressbar"]')).not.toBeNull();

    await act(async () => finish("done"));
    expect(onSuccess).toHaveBeenCalledWith("done");
    expect(page.button.disabled).toBe(false);
    expect(page.button.querySelector('[role="progressbar"]')).toBeNull();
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
      expect(page.button.disabled).toBe(false);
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
    expect(page.button.disabled).toBe(true);
    expect(page.button.querySelector('[role="progressbar"]')).not.toBeNull();
  } finally {
    await page.unmount();
  }
});
