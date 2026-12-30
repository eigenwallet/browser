import { SwapSetupErrorKind } from "gui-shared/models";
import type {
  WebsiteStartRequest,
  WebsiteStartStep,
} from "@/protocol/websiteRequests";

type HeldStart = {
  id: string;
  confirm: (() => void) | null;
  back: (() => void) | null;
  close: (() => void) | null;
  stop: () => void;
};
let held: HeldStart | null = null;

export function confirmWebsiteStart(id: string) {
  if (held?.id !== id || held.confirm === null)
    throw new Error("This swap is no longer waiting for its addresses");
  held.confirm();
}

export function backWebsiteStart(id: string) {
  if (held?.id !== id || held.back === null)
    throw new Error("This swap is not waiting for a deposit");
  held.back();
}

export function closeWebsiteStart(id: string) {
  if (held?.id !== id || held.close === null)
    throw new Error("This swap can no longer be closed");
  held.close();
}

export function endWebsiteStart() {
  held?.stop();
}

export async function awaitWebsiteStart<Addresses>({
  origin,
  privateWindow,
  maker,
  enteredSats,
  funded,
  checkAmount,
  addresses,
  start,
  subscribe,
  signal,
  focus,
  busy,
  refused,
  show,
}: {
  origin: string;
  privateWindow: boolean;
  maker: { label: string; peerId: string };
  enteredSats: number;
  funded: () => boolean | null;
  checkAmount: () => void;
  addresses: () => Addresses;
  start: (addresses: Addresses) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
  signal: AbortSignal;
  focus: () => Promise<unknown>;
  busy: () => boolean;
  refused: (message: string, kind: SwapSetupErrorKind | null) => Error;
  show: (start: WebsiteStartRequest | null) => void;
}) {
  if (held !== null || busy())
    throw refused(
      "The wallet extension is holding another swap. Finish or close it in the extension, then try again.",
      SwapSetupErrorKind.WalletBusy,
    );
  if (signal.aborted) throw new Error("The website disconnected");
  const id = crypto.randomUUID();
  const answers: HeldStart = {
    id,
    confirm: null,
    back: null,
    close: null,
    stop: () => {},
  };
  const showStep = (step: WebsiteStartStep) =>
    show({ id, origin, privateWindow, maker, enteredSats, step });

  let unsubscribe: (() => void) | undefined;
  const stopWaiting = () => {
    unsubscribe?.();
    unsubscribe = undefined;
  };
  const until = (ready: () => boolean) =>
    new Promise<void>((resolve, reject) => {
      const settled = () => {
        try {
          if (!ready()) return false;
          resolve();
        } catch (error) {
          reject(error);
        }
        return true;
      };
      if (settled()) return;
      unsubscribe = subscribe(() => {
        if (settled()) stopWaiting();
      });
    });

  let removeAbort: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    const abort = () => reject(new Error("The website disconnected"));
    signal.addEventListener("abort", abort, { once: true });
    removeAbort = () => signal.removeEventListener("abort", abort);
    answers.close = () =>
      reject(
        refused(
          "You closed the swap in the wallet extension, so this website did not start it.",
          null,
        ),
      );
    answers.stop = () =>
      reject(new Error("The wallet engine stopped before the swap started"));
  });
  ended.catch(() => {});
  const answered = () =>
    new Promise<Addresses>((resolve) => {
      answers.confirm = () => {
        answers.confirm = null;
        resolve(addresses());
      };
    });
  const wentBack = () =>
    new Promise<true>((resolve) => {
      answers.back = () => {
        answers.back = null;
        stopWaiting();
        resolve(true);
      };
    });

  let answer = answered();
  held = answers;
  try {
    showStep("details");
    await Promise.race([focus(), ended]);
    for (;;) {
      const chosen = await Promise.race([answer, ended]);
      if (funded() === null) {
        showStep("checking");
        await Promise.race([until(() => funded() !== null), ended]);
      }
      if (funded() !== true) {
        checkAmount();
        showStep("deposit");
        const back = await Promise.race([
          until(() => {
            const ready = funded();
            if (ready === false) checkAmount();
            return ready === true;
          }).then(() => false),
          wentBack(),
          ended,
        ]);
        answers.back = null;
        if (back) {
          answer = answered();
          showStep("details");
          continue;
        }
      }
      checkAmount();
      answers.close = null;
      showStep("starting");
      await Promise.race([start(chosen), ended]);
      return;
    }
  } finally {
    stopWaiting();
    removeAbort?.();
    held = null;
    show(null);
  }
}
