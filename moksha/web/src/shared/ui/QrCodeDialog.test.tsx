// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import QrCodeDialog from "./QrCodeDialog";

vi.mock("react-qr-code", () => ({
  default: ({ value, ...props }: { value: string }) => (
    <svg data-value={value} {...props} />
  ),
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function untilDialogGone() {
  for (
    let wait = 0;
    wait < 20 && document.querySelector('[role="dialog"]') !== null;
    wait += 1
  )
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
}

function Page() {
  const [open, setOpen] = useState(true);
  return (
    <QrCodeDialog
      open={open}
      onClose={() => setOpen(false)}
      title="Scan to deposit"
      value="bitcoin:bc1qexample?amount=0.01"
      label="Deposit QR code"
      testId="deposit-qr"
      actions={<button type="button">Copy</button>}
    >
      <span>Below the code</span>
    </QrCodeDialog>
  );
}

it("shows the code of its value under its title, with its text and actions", async () => {
  await act(async () => root.render(<Page />));

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const title = document.getElementById(
    dialog.getAttribute("aria-labelledby")!,
  );
  expect(title?.textContent).toBe("Scan to deposit");
  expect(document.activeElement).toBe(title);
  const code = dialog.querySelector('[data-testid="deposit-qr"] svg')!;
  expect(code.getAttribute("data-value")).toBe(
    "bitcoin:bc1qexample?amount=0.01",
  );
  expect(code.getAttribute("aria-label")).toBe("Deposit QR code");
  expect(dialog.textContent).toContain("Below the code");
  expect(
    [...dialog.querySelectorAll("button")].map((button) => button.textContent),
  ).toEqual(["Copy", "Done"]);
});

it("keeps the entire code together when the dialog needs to scroll", async () => {
  await act(async () => root.render(<Page />));

  const content = document.querySelector('[data-testid="deposit-qr"]')!;
  expect(getComputedStyle(content).flexShrink).toBe("0");
});

it("reveals the QR actions when tabbing to Done", async () => {
  await act(async () => root.render(<Page />));

  const done = document.querySelectorAll('[role="dialog"] button')[1];
  const actions = done.parentElement!;
  actions.scrollIntoView = vi.fn();
  done.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  expect(actions.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
});

it("closes with Escape", async () => {
  await act(async () => root.render(<Page />));

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () =>
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await untilDialogGone();
});

it("closes with Done", async () => {
  await act(async () => root.render(<Page />));

  const done = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((button) => button.textContent === "Done")!;
  await act(async () => done.click());
  await untilDialogGone();
});
