// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WebsiteControlReview } from "./WebsiteControlDialog";
import type { WebsiteControlRequest } from "@/protocol/websiteRequests";

vi.mock("gui-shared/components", () => ({ SatsAmount: () => null }));

it("requires a full focused second for each approval, including after tab switches", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const answer = vi.fn();
  const request: WebsiteControlRequest = {
    id: "first",
    origin: "https://site.test",
    command: {
      cmd: "cancel_swap",
      args: { swap_id: "swap", disable_auto_resume: true },
    },
  };
  const accept = () =>
    container.querySelector<HTMLButtonElement>(
      '[data-testid="website-control-accept"]',
    )!;
  try {
    await act(async () =>
      root.render(
        <WebsiteControlReview
          request={request}
          respond={answer}
          error={null}
        />,
      ),
    );
    await act(async () => accept().click());
    expect(answer).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(999));
    expect(accept().disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(accept().disabled).toBe(false);
    focus.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(accept().disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(accept().disabled).toBe(true);
    focus.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => accept().click());
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith(true);
    const next = { ...request, id: "second", answer: vi.fn() };
    await act(async () =>
      root.render(
        <WebsiteControlReview
          request={next}
          respond={next.answer}
          error={null}
        />,
      ),
    );
    expect(accept().disabled).toBe(true);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="website-control-decline"]',
        )!
        .click(),
    );
    expect(next.answer).toHaveBeenCalledTimes(1);
    expect(next.answer).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    focus.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
