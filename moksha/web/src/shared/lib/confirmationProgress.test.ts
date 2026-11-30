import { confirmationProgress } from "gui-shared/components";
import { describe, expect, it } from "vitest";

describe("confirmationProgress", () => {
  it("maps confirmations onto the bar, creeps the buffer and clamps counts", () => {
    expect(confirmationProgress(0, 10, 0)).toEqual({
      value: 0,
      valueBuffer: 0,
    });
    expect(confirmationProgress(5, 10, 0)).toEqual({
      value: 50,
      valueBuffer: 50,
    });
    expect(confirmationProgress(10, 10, 0)).toEqual({
      value: 100,
      valueBuffer: 100,
    });

    expect(confirmationProgress(5, 10, 60_000).valueBuffer).toBe(55);
    expect(confirmationProgress(5, 10, 120_000).valueBuffer).toBe(60);
    expect(confirmationProgress(5, 10, 600_000).valueBuffer).toBe(60);
    expect(confirmationProgress(10, 10, 600_000).valueBuffer).toBe(100);

    expect(confirmationProgress(-1, 10, 0).value).toBe(0);
    expect(confirmationProgress(12, 10, 0).value).toBe(100);
  });
});
