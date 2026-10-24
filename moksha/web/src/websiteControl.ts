import type { Command } from "gui-shared/models";

export type WebsiteControlRequest = {
  id: string;
  origin: string;
  command: Extract<
    Command,
    { cmd: "start_swap" | "cancel_swap" | "resume_swap" }
  >;
};
export type WebsiteControl = WebsiteControlRequest & {
  answer: (allow: boolean) => Promise<void>;
};
let current: WebsiteControl | null = null;
let settle: ((allow: boolean) => void) | null = null;
const listeners = new Set<() => void>();
export const websiteControlSnapshot = () => current;
export function subscribeWebsiteControl(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: WebsiteControl | null) {
  current = next;
  for (const listener of listeners) listener();
}

export function answerWebsiteControl(id: string, allow: boolean) {
  if (current?.id !== id || settle === null)
    throw new Error("This website request is no longer waiting for review");
  settle(allow);
}

export function websiteControlReceived(
  request: WebsiteControlRequest | null,
  answer: (id: string, allow: boolean) => Promise<void>,
) {
  if (request?.id === current?.id) return;
  publish(
    request === null
      ? null
      : { ...request, answer: (allow) => answer(request.id, allow) },
  );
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
  const id = crypto.randomUUID();
  let cancel!: () => void;
  const review = new Promise<boolean>((resolve) => {
    let settled = false;
    const answer = (allow: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      settle = null;
      publish(null);
      resolve(allow);
    };
    const abort = () => answer(false);
    cancel = abort;
    const timeout = setTimeout(abort, 120_000);
    signal.addEventListener("abort", abort, { once: true });
    settle = answer;
    publish({
      id,
      origin,
      command,
      answer: async (allow) => answerWebsiteControl(id, allow),
    });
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
