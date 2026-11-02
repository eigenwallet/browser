import { enqueueSnackbar } from "notistack";

import { extensionRole } from "./extensionRole";

export const ENGINE_BUSY = "EngineBusy";

export function engineBusyError(message: string): Error {
  const error = new Error(message);
  error.name = ENGINE_BUSY;
  return error;
}

export function isEngineBusy(error: unknown): boolean {
  return error instanceof Error && error.name === ENGINE_BUSY;
}

export function reportEngineBusy(error: unknown): void {
  if (extensionRole === "owner" || !isEngineBusy(error)) return;
  enqueueSnackbar((error as Error).message, {
    variant: "error",
    preventDuplicate: true,
  });
}
