import { type Command, SwapSetupErrorKind } from "gui-shared/models";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import type { WebsiteControlRequest } from "@/protocol/websiteRequests";

let held: {
  id: string;
  settle: (allow: boolean) => void;
  stop: () => void;
} | null = null;

export function answerWebsiteControl(id: string, allow: boolean) {
  if (held?.id !== id)
    throw new Error("This website request is no longer waiting for review");
  held.settle(allow);
}

export function endWebsiteControl() {
  held?.stop();
}

const actions: Record<WebsiteControlRequest["command"]["cmd"], string> = {
  cancel_swap: "stop a swap",
  resume_swap: "resume a swap",
};

export async function approveWebsiteControl(
  origin: string,
  command: WebsiteControlRequest["command"],
  signal: AbortSignal,
  focus: () => Promise<unknown>,
  show: (request: WebsiteControlRequest | null) => void,
) {
  const action = actions[command.cmd];
  if (held !== null)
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
      held = null;
      show(null);
      resolve(outcome);
    };
    const abort = () => finish("declined");
    cancel = abort;
    const timeout = setTimeout(() => finish("expired"), 120_000);
    signal.addEventListener("abort", abort, { once: true });
    held = {
      id,
      settle: (allow) => finish(allow ? "allowed" : "declined"),
      stop: () => finish("stopped"),
    };
    show({ id, origin, command });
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
