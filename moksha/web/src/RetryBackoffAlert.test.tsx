import { describe, expect, it, vi } from "vitest";
import { SwapStatePage } from "gui-shared/components";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type SwapState,
} from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import type { BrowserSwapDriver } from "./browserSwapsSlice";
import {
  activeRetryDeadline,
  retryAlertHandlers,
  RetryBackoffAlertView,
  secondsUntilRetry,
} from "./RetryBackoffAlert";

describe("RetryBackoffAlert", () => {
  it("counts down to zero without displaying a negative wait", () => {
    expect(secondsUntilRetry(43_001, 1_000)).toBe(43);
    expect(secondsUntilRetry(43_001, 43_001)).toBe(0);
    expect(secondsUntilRetry(43_001, 50_000)).toBe(0);
  });

  it("renders a retry signal as waiting rather than stopped", () => {
    const state: SwapState = {
      swapId: "retrying-swap",
      curr: {
        type: "Released",
        content: { next_auto_resume_at_unix_ms: 43_000 },
      },
      prev: { type: "Resuming" },
      quote: null,
    };

    const markup = renderToStaticMarkup(<SwapStatePage state={state} />);

    expect(markup).toContain("Waiting to retry the swap");
    expect(markup).not.toContain("The swap was stopped");
  });

  it("does not present a terminal driver as retrying", () => {
    const state: SwapState = {
      swapId: "dead-swap",
      curr: {
        type: "Released",
        content: { next_auto_resume_at_unix_ms: 43_000 },
      },
      prev: { type: "Resuming" },
      quote: null,
    };
    const waiting: BrowserSwapDriver = {
      kind: SwapDriverKind.Resume,
      phase: SwapDriverPhase.WaitingRetry,
      terminal: null,
    };
    const failed: BrowserSwapDriver = {
      ...waiting,
      phase: null,
      terminal: { type: "Failed", content: { error: "retry task stopped" } },
    };

    expect(activeRetryDeadline(state, waiting)).toBe(43_000);
    expect(activeRetryDeadline(state, failed)).toBeNull();
  });

  it("makes the whole warning invoke immediate resume", () => {
    const resume = vi.fn();
    const handlers = retryAlertHandlers(resume);

    handlers.onClick();

    expect(resume).toHaveBeenCalledOnce();
  });

  it("keeps a rejected immediate resume rendered", () => {
    const markup = renderToStaticMarkup(
      <RetryBackoffAlertView
        secondsLeft={12}
        pending={false}
        error="the retry task stopped"
        onResume={() => undefined}
      />,
    );

    expect(markup).toContain("Resume failed: the retry task stopped");
  });
});
