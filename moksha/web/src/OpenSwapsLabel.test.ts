import { expect, test } from "vitest";
import { openSwapsLabel } from "./openSwaps";

const swap = (running: boolean) => ({
  swapId: "swap",
  running,
  step: "step",
});

test("the chip says running or stopped only when that fits every swap", () => {
  expect(openSwapsLabel([swap(true)])).toBe("One swap running");
  expect(openSwapsLabel([swap(true), swap(true)])).toBe("2 swaps running");
  expect(openSwapsLabel([swap(false)])).toBe("One swap stopped");
  expect(openSwapsLabel([swap(false), swap(false)])).toBe("2 swaps stopped");
  expect(openSwapsLabel([swap(true), swap(false), swap(true)])).toBe(
    "3 open swaps",
  );
});
