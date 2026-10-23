import type { Command } from "gui-shared/models";

export type WebsiteControl = {
  origin: string;
  command: Extract<
    Command,
    { cmd: "start_swap" | "cancel_swap" | "resume_swap" }
  >;
  answer: (allow: boolean) => void;
};
let current: WebsiteControl | null = null;
const listeners = new Set<() => void>();
export const websiteControlSnapshot = () => current;
export function subscribeWebsiteControl(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function approveWebsiteControl(
  origin: string,
  command: WebsiteControl["command"],
  signal: AbortSignal,
  focus: () => Promise<unknown>,
) {
  if (current !== null)
    throw new Error("Another website request is waiting for your review");
  if (signal.aborted) throw new Error("The website disconnected");
  let cancel!: () => void;
  const review = new Promise<boolean>((resolve) => {
    let settled = false;
    const answer = (allow: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      current = null;
      for (const listener of listeners) listener();
      resolve(allow);
    };
    const abort = () => answer(false);
    cancel = abort;
    const timeout = setTimeout(abort, 120_000);
    signal.addEventListener("abort", abort, { once: true });
    current = { origin, command, answer };
    for (const listener of listeners) listener();
  });
  try {
    await focus();
    if (!(await review))
      throw new Error("The website request was declined or expired");
    if (signal.aborted) throw new Error("The website disconnected");
  } finally {
    cancel();
  }
}
