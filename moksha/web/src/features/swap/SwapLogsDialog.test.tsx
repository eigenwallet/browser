// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { toLogLine } from "@/shared/ui/logViewer/logLines";
import { isRelatedToSwap } from "./SwapLogsDialog";

describe("swap log diagnostics", () => {
  it("finds the swap UUID in structured and plain persisted logs", () => {
    const swapId = "2476dad5-f46f-4a33-94e6-d696deefa504";
    const structured = {
      timestamp: "2026-09-02T00:00:00Z",
      level: "INFO" as const,
      fields: { message: "swap progressed", swap_id: swapId },
    };

    const line = (log: typeof structured | string) =>
      toLogLine({ log, hash: String(log) });
    expect(isRelatedToSwap(line(structured), swapId)).toBe(true);
    expect(isRelatedToSwap(line(`failed swap ${swapId}`), swapId)).toBe(true);
    expect(isRelatedToSwap(line(structured), "another-swap")).toBe(false);
  });
});
