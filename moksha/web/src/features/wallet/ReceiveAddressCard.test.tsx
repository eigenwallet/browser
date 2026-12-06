// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SnackbarProvider } from "notistack";
import { configureHost, type Host } from "gui-shared/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiveAddressCard } from "./ReceiveAddressCard";

vi.mock("gui-shared/components", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/shared/test/testSupport")).displayComponents,
}));

const copyToClipboard = vi.fn(async (_content: string) => {});
configureHost({ copyToClipboard } as unknown as Host);

const address = "bcrt1qreceivexxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

let root: Root | null = null;

async function render() {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <SnackbarProvider>
        <ReceiveAddressCard address={address} />
      </SnackbarProvider>,
    ),
  );
}

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function untilDialogGone() {
  for (
    let wait = 0;
    wait < 20 && document.querySelector('[role="dialog"]') !== null;
    wait += 1
  )
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("ReceiveAddressCard", () => {
  it("shows the address with its copy and QR code buttons", async () => {
    await render();

    expect(byTestId("receive-address")?.textContent).toBe(address);
    expect(byTestId("receive-address-copy")?.textContent).toBe("Copy address");
    expect(byTestId("receive-address-qr-open")?.textContent).toBe(
      "Show QR code",
    );
    expect(byTestId("receive-address-qr")).toBeNull();
  });

  it("copies the address from its button and from the address, and says so", async () => {
    copyToClipboard.mockClear();
    await render();
    const copy = byTestId("receive-address-copy")!;
    expect(copy.querySelector('[data-testid="ContentCopyIcon"]')).not.toBeNull();

    await act(async () => byTestId("receive-address")!.click());
    expect(copyToClipboard).toHaveBeenCalledWith(address);
    expect(copy.querySelector('[data-testid="CheckIcon"]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Copied",
      ),
    );
    expect(document.querySelector('[role="status"]')).toBeNull();

    await act(async () => copy.click());
    expect(copyToClipboard).toHaveBeenCalledTimes(2);
  });

  it("shows the QR code of the address in a dialog, and closes it with Done", async () => {
    await render();
    await act(async () => byTestId("receive-address-qr-open")!.click());

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Scan QR code");
    expect(dialog.textContent).toContain(address);
    expect(dialog.querySelector('svg[aria-label="QR code"]')).not.toBeNull();

    const done = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Done",
    )!;
    await act(async () => done.click());
    await untilDialogGone();
  });
});
