// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Button } from "@mui/material";
import { openExtensionWallet } from "./extensionTransport";
import SwapLogsDialog from "./SwapLogsDialog";
import SwapStepFrame from "./SwapStepFrame";

vi.mock("./extensionTransport", () => ({
  usesExtension: true,
  openExtensionWallet: vi.fn(),
}));

it("leads a website to the extension for logs, for a swap and for the deposit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <>
        <SwapLogsDialog swapId="swap" />
        <SwapLogsDialog swapId={null} />
      </>,
    ),
  );
  for (const testId of ["swap-logs-swap", "swap-logs"]) {
    const button = container.querySelector<HTMLButtonElement>(
      `[data-testid="${testId}"]`,
    )!;
    expect(button.getAttribute("aria-label")).toBe(
      "View logs in the extension",
    );
    await act(async () => button.click());
  }
  expect(openExtensionWallet).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("keeps the log button in place when a step cannot be closed", () => {
  const frame = (onClose?: () => void) =>
    renderToStaticMarkup(
      <SwapStepFrame
        step={2}
        title="Step"
        logsSwapId="swap"
        onClose={onClose}
        footer={<Button>Next</Button>}
      >
        Body
      </SwapStepFrame>,
    );

  expect(frame(() => {})).toContain('data-testid="swap-logs-swap"');
  expect(frame(() => {})).toContain('data-testid="swap-step-close"');
  expect(frame()).toContain('data-testid="swap-logs-swap"');
  expect(frame()).not.toContain('data-testid="swap-step-close"');
});
