import { expect, it, vi } from "vitest";

const enqueueSnackbar = vi.hoisted(() => vi.fn());
vi.mock("notistack", () => ({ enqueueSnackbar }));

import {
  ENGINE_BUSY,
  engineBusyError,
  isEngineBusy,
  reportEngineBusy,
} from "./engineBusy";

it("shows only the refusal of a full command queue", () => {
  const error = engineBusyError("The engine is busy");
  expect(error.name).toBe(ENGINE_BUSY);
  expect(isEngineBusy(error)).toBe(true);
  expect(isEngineBusy(new Error("Invalid Monero address"))).toBe(false);

  reportEngineBusy(new Error("Invalid Monero address"));
  reportEngineBusy("not an error at all");
  expect(enqueueSnackbar).not.toHaveBeenCalled();

  reportEngineBusy(error);
  expect(enqueueSnackbar).toHaveBeenCalledOnce();
  expect(enqueueSnackbar).toHaveBeenCalledWith("The engine is busy", {
    variant: "error",
    preventDuplicate: true,
  });
});
