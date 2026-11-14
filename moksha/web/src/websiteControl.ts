import { type Command, SwapSetupErrorKind } from "gui-shared/models";
import { EngineCommandError } from "./swapSetupErrors";

export type WebsiteControlRequest = {
  id: string;
  origin: string;
  command: Extract<Command, { cmd: "cancel_swap" | "resume_swap" }>;
};
export type WebsiteControl = WebsiteControlRequest & {
  answer: (allow: boolean) => Promise<void>;
};
let current: WebsiteControl | null = null;
let settle: ((allow: boolean) => void) | null = null;
let stop: (() => void) | null = null;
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

export function endWebsiteControl() {
  stop?.();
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

const actions: Record<WebsiteControl["command"]["cmd"], string> = {
  cancel_swap: "stop a swap",
  resume_swap: "resume a swap",
};

export class WebsiteRequestRefused extends EngineCommandError {
  constructor(
    message: string,
    kind: SwapSetupErrorKind | null = SwapSetupErrorKind.Other,
  ) {
    super(message, kind);
  }
}

export async function approveWebsiteControl(
  origin: string,
  command: WebsiteControl["command"],
  signal: AbortSignal,
  focus: () => Promise<unknown>,
) {
  const action = actions[command.cmd];
  if (current !== null)
    throw new WebsiteRequestRefused(
      `The wallet extension is reviewing another website request, so this website cannot ${action} now. Answer that request in the extension, then try again.`,
    );
  if (signal.aborted) throw new Error("The website disconnected");
  const id = crypto.randomUUID();
  let cancel!: () => void;
  type Outcome = "allowed" | "declined" | "expired" | "stopped";
  const review = new Promise<Outcome>((resolve) => {
    let settled = false;
    const finish = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      settle = null;
      stop = null;
      publish(null);
      resolve(outcome);
    };
    const abort = () => finish("declined");
    cancel = abort;
    const timeout = setTimeout(() => finish("expired"), 120_000);
    signal.addEventListener("abort", abort, { once: true });
    settle = (allow) => finish(allow ? "allowed" : "declined");
    stop = () => finish("stopped");
    publish({
      id,
      origin,
      command,
      answer: async (allow) => answerWebsiteControl(id, allow),
    });
  });
  try {
    await focus();
    const outcome = await review;
    if (signal.aborted) throw new Error("The website disconnected");
    if (outcome === "stopped")
      throw new Error("The wallet engine stopped during the review");
    if (outcome === "declined")
      throw new WebsiteRequestRefused(
        `You did not allow this website to ${action} in the wallet extension.`,
      );
    if (outcome === "expired")
      throw new WebsiteRequestRefused(
        `The wallet extension got no answer within 2 minutes, so this website did not ${action}.`,
      );
  } finally {
    cancel();
  }
}
