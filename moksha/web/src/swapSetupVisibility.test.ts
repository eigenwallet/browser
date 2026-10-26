import { describe, expect, it } from "vitest";
import { swapCardHidesSetup, swapSetupVisibility } from "./swapSetupVisibility";

describe("swapSetupVisibility", () => {
  it("shows the widget until a swap started here hides it", () => {
    expect(
      swapSetupVisibility({
        settingUp: false,
        swapRunning: true,
        revealed: false,
        hiddenGeneration: 0,
        offeredGeneration: null,
      }),
    ).toBe("widget");
  });

  it("hides the widget after a start, then offers a new swap", () => {
    expect(
      swapSetupVisibility({
        settingUp: false,
        swapRunning: true,
        revealed: false,
        hiddenGeneration: 1,
        offeredGeneration: null,
      }),
    ).toBe("hidden");
    expect(
      swapSetupVisibility({
        settingUp: false,
        swapRunning: true,
        revealed: false,
        hiddenGeneration: 1,
        offeredGeneration: 1,
      }),
    ).toBe("new-swap-button");
  });

  it("shows the widget again once revealed, until the next start", () => {
    expect(
      swapSetupVisibility({
        settingUp: false,
        swapRunning: true,
        revealed: true,
        hiddenGeneration: 1,
        offeredGeneration: 1,
      }),
    ).toBe("widget");
    expect(
      swapSetupVisibility({
        settingUp: false,
        swapRunning: true,
        revealed: false,
        hiddenGeneration: 2,
        offeredGeneration: 1,
      }),
    ).toBe("hidden");
  });

  it.each([null, 1])(
    "immediately restores the widget when no swap is running (offer: %s)",
    (offeredGeneration) => {
      expect(
        swapSetupVisibility({
          settingUp: false,
          swapRunning: false,
          revealed: false,
          hiddenGeneration: 1,
          offeredGeneration,
        }),
      ).toBe("widget");
    },
  );

  it.each([
    { revealed: false, hiddenGeneration: 0, offeredGeneration: null },
    { revealed: false, hiddenGeneration: 1, offeredGeneration: 1 },
    { revealed: true, hiddenGeneration: 1, offeredGeneration: 1 },
  ])("offers no form while a swap is set up (%o)", (state) => {
    expect(
      swapSetupVisibility({ settingUp: true, swapRunning: true, ...state }),
    ).toBe("hidden");
  });
});

describe("swapCardHidesSetup", () => {
  const base = {
    startedHere: false,
    driverRunning: false,
    choosingOffer: false,
    awaitingDeposit: false,
  };

  it("hides the widget for a swap started on this page", () => {
    expect(swapCardHidesSetup({ ...base, startedHere: true })).toBe(true);
  });

  it("hides the widget for a swap resumed after a reload", () => {
    expect(swapCardHidesSetup({ ...base, driverRunning: true })).toBe(true);
  });

  it("waits while the user is on a swap offer or the deposit page", () => {
    expect(
      swapCardHidesSetup({ ...base, driverRunning: true, choosingOffer: true }),
    ).toBe(false);
    expect(
      swapCardHidesSetup({
        ...base,
        driverRunning: true,
        awaitingDeposit: true,
      }),
    ).toBe(false);
  });

  it("keeps the widget for a stored swap that no driver runs", () => {
    expect(swapCardHidesSetup(base)).toBe(false);
  });
});
