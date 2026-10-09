import { describe, expect, it } from "vitest";
import { isRelatedToSwap } from "./SwapLogsDialog";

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
