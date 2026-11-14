import { describe, expect, it } from "vitest";
import { swapCardHidesSetup, swapSetupVisibility } from "./swapSetupVisibility";

describe("swapSetupVisibility", () => {
  it.each([
    [false, true, false, 0, null, "widget"],
    [false, true, false, 1, null, "hidden"],
    [false, true, false, 1, 1, "new-swap-button"],
    [false, true, true, 1, 1, "widget"],
    [false, true, false, 2, 1, "hidden"],
    [false, false, false, 1, null, "widget"],
    [false, false, false, 1, 1, "widget"],
    [true, true, false, 0, null, "hidden"],
    [true, true, false, 1, 1, "hidden"],
    [true, true, true, 1, 1, "hidden"],
  ] as const)(
    "settingUp %s, swapRunning %s, revealed %s, hidden %s, offered %s: %s",
    (
      settingUp,
      swapRunning,
      revealed,
      hiddenGeneration,
      offeredGeneration,
      expected,
    ) => {
      expect(
        swapSetupVisibility({
          settingUp,
          swapRunning,
          revealed,
          hiddenGeneration,
          offeredGeneration,
        }),
      ).toBe(expected);
    },
  );
});

describe("swapCardHidesSetup", () => {
  it.each([
    [false, true, false, true, false],
    [true, false, false, false, true],
    [false, true, false, false, true],
    [false, true, true, false, false],
    [false, false, false, false, false],
  ])(
    "startedHere %s, driverRunning %s, choosingOffer %s, holdingStart %s: %s",
    (startedHere, driverRunning, choosingOffer, holdingStart, expected) => {
      expect(
        swapCardHidesSetup({
          startedHere,
          driverRunning,
          choosingOffer,
          holdingStart,
        }),
      ).toBe(expected);
    },
  );
});
