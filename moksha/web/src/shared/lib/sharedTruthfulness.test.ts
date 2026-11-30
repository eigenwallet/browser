import { conservativeBitcoinSyncProgress } from "gui-shared/utils";
import { describe, expect, it } from "vitest";

describe("shared progress states", () => {
  it("does not manufacture zero progress for an explicitly unknown reading", () => {
    expect(conservativeBitcoinSyncProgress([{ type: "Unknown" }])).toEqual({
      type: "Unknown",
    });
  });

  it("aggregates known readings without converting unknown readings to zero", () => {
    expect(
      conservativeBitcoinSyncProgress([
        { type: "Unknown" },
        { type: "Known", content: { consumed: 4, total: 10 } },
        { type: "Known", content: { consumed: 3, total: 5 } },
      ]),
    ).toEqual({
      type: "Known",
      content: { consumed: 7, total: 15 },
    });
  });
});
