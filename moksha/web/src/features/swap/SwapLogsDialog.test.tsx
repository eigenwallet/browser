// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { openExtensionWallet } from "@/engine-client/extensionTransport";
import SwapLogsDialog, { isRelatedToSwap } from "./SwapLogsDialog";

vi.mock("@/engine-client/extensionTransport", () => ({
  usesExtension: true,
  openExtensionWallet: vi.fn(),
}));

describe("swap log diagnostics", () => {
  it("finds the swap UUID in structured and plain persisted logs", () => {
    const swapId = "2476dad5-f46f-4a33-94e6-d696deefa504";
    const structured = {
      timestamp: "2026-09-02T00:00:00Z",
      level: "INFO" as const,
      fields: { message: "swap progressed", swap_id: swapId },
    };

    expect(isRelatedToSwap(structured, swapId)).toBe(true);
    expect(isRelatedToSwap(`failed swap ${swapId}`, swapId)).toBe(true);
    expect(isRelatedToSwap(structured, "another-swap")).toBe(false);
  });
});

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
    vi.mocked(openExtensionWallet).mockClear();
    await act(async () => button.click());
    expect(openExtensionWallet).toHaveBeenCalled();
  }
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
