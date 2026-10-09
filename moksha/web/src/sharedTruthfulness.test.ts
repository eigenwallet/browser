import {
  conservativeBitcoinSyncProgress,
  parseOfferExpiration,
  serializeCliLog,
} from "gui-shared/utils";
import { describe, expect, it } from "vitest";

describe("shared progress states", () => {
  it("does not manufacture zero progress for an explicitly unknown reading", () => {
    expect(
      conservativeBitcoinSyncProgress([{ type: "Unknown" }]),
    ).toEqual({ type: "Unknown" });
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

  it("keeps an invalid offer deadline distinct from an expired offer", () => {
    expect(parseOfferExpiration(Number.NaN)).toEqual({
      type: "invalid",
      error: "The backend did not provide a usable approval deadline.",
    });
    expect(parseOfferExpiration(1_800_000_000)).toEqual({
      type: "valid",
      seconds: 1_800_000_000,
    });
  });

  it("does not give an absent log target the identity of an empty target", () => {
    const common = {
      timestamp: "2026-08-11T12:00:00Z",
      level: "INFO" as const,
      fields: { message: "same message" },
    };

    expect(serializeCliLog(common)).not.toBe(
      serializeCliLog({ ...common, target: "" }),
    );
  });
});
