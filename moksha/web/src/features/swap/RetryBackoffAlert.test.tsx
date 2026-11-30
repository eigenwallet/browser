import { describe, expect, it } from "vitest";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type SwapState,
  SwapSetupErrorKind,
} from "gui-shared/models";
import type { BrowserSwapDriver } from "@/state/swapsSlice";
import { activeRetryDeadline } from "./RetryBackoffAlert";
import { secondsUntilDeadline } from "@/shared/lib/useNow";

describe("RetryBackoffAlert", () => {
  it("counts down to zero without displaying a negative wait", () => {
    expect(secondsUntilDeadline(43_001, 1_000)).toBe(43);
    expect(secondsUntilDeadline(43_001, 43_001)).toBe(0);
    expect(secondsUntilDeadline(43_001, 50_000)).toBe(0);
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
      terminal: {
        type: "Failed",
        content: {
          error: "retry task stopped",
          kind: SwapSetupErrorKind.Other,
        },
      },
    };

    expect(activeRetryDeadline(state, waiting)).toBe(43_000);
    expect(activeRetryDeadline(state, failed)).toBeNull();
  });
});
