import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueueSnackbar = vi.hoisted(() => vi.fn());
vi.mock("notistack", () => ({ enqueueSnackbar }));
const role = vi.hoisted(() => ({ value: "ui" as string | null }));
vi.mock("./extensionRole", () => ({
  get extensionRole() {
    return role.value;
  },
}));

import {
  ENGINE_BUSY,
  engineBusyError,
  isEngineBusy,
  reportEngineBusy,
} from "./engineBusy";

describe("the refusal of a full command queue", () => {
  beforeEach(() => {
    enqueueSnackbar.mockClear();
    role.value = "ui";
  });

  it("carries the name that the engine gives it", () => {
    const error = engineBusyError("The engine is busy; try again in a moment");
    expect(error.name).toBe(ENGINE_BUSY);
    expect(isEngineBusy(error)).toBe(true);
  });

  it("shows the message of the engine to the person", () => {
    reportEngineBusy(engineBusyError("The engine is busy"));
    expect(enqueueSnackbar).toHaveBeenCalledWith("The engine is busy", {
      variant: "error",
      preventDuplicate: true,
    });
  });

  it("shows nothing for another failure", () => {
    reportEngineBusy(new Error("Invalid Monero address"));
    reportEngineBusy("not an error at all");
    expect(enqueueSnackbar).not.toHaveBeenCalled();
    expect(isEngineBusy(new Error("Invalid Monero address"))).toBe(false);
  });

  it("shows nothing in the background page, which has no user interface", () => {
    role.value = "owner";
    reportEngineBusy(engineBusyError("The engine is busy"));
    expect(enqueueSnackbar).not.toHaveBeenCalled();
  });
});
