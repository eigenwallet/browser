import { SwapSetupErrorKind } from "gui-shared/models";

export type WebsiteStartStep =
  | "details"
  | "checking"
  | "deposit"
  | "starting";

export type WebsiteStartRequest = {
  id: string;
  origin: string;
  lockSats: number;
  step: WebsiteStartStep;
};
export type WebsiteStart = WebsiteStartRequest & {
  confirm: () => Promise<void>;
  back: () => Promise<void>;
  close: () => Promise<void>;
};

let current: WebsiteStart | null = null;
let answerConfirm: (() => void) | null = null;
let answerBack: (() => void) | null = null;
let answerClose: (() => void) | null = null;
let answerStop: (() => void) | null = null;
const listeners = new Set<() => void>();
export const websiteStartSnapshot = () => current;
export function subscribeWebsiteStart(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: WebsiteStart | null) {
  current = next;
  for (const listener of listeners) listener();
}

export function confirmWebsiteStart(id: string) {
  if (current?.id !== id || answerConfirm === null)
    throw new Error("This swap is no longer waiting for its addresses");
  answerConfirm();
}

export function backWebsiteStart(id: string) {
  if (current?.id !== id || answerBack === null)
    throw new Error("This swap is not waiting for a deposit");
  answerBack();
}

export function closeWebsiteStart(id: string) {
  if (current?.id !== id || answerClose === null)
    throw new Error("This swap can no longer be closed");
  answerClose();
}

export function endWebsiteStart() {
  answerStop?.();
}

export function websiteStartReceived(
  request: WebsiteStartRequest | null,
  confirm: (id: string) => Promise<void>,
  close: (id: string) => Promise<void>,
  back: (id: string) => Promise<void>,
) {
  if (request?.id === current?.id && request?.step === current?.step) return;
  publish(
    request === null
      ? null
      : {
          ...request,
          confirm: () => confirm(request.id),
          back: () => back(request.id),
          close: () => close(request.id),
        },
  );
}

export async function awaitWebsiteStart<Addresses>({
  origin,
  lockSats,
  funded,
  checkAmount,
  addresses,
  start,
  subscribe,
  signal,
  focus,
  refused,
}: {
  origin: string;
  lockSats: number;
  funded: () => boolean | null;
  checkAmount: () => void;
  addresses: () => Addresses;
  start: (addresses: Addresses) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
  signal: AbortSignal;
  focus: () => Promise<unknown>;
  refused: (message: string, kind: SwapSetupErrorKind | null) => Error;
}) {
  if (current !== null)
    throw refused(
      "The wallet extension is holding another swap. Finish or close it in the extension, then try again.",
      SwapSetupErrorKind.WalletBusy,
    );
  if (signal.aborted) throw new Error("The website disconnected");
  const id = crypto.randomUUID();
  const show = (step: WebsiteStartStep) =>
    publish({
      id,
      origin,
      lockSats,
      step,
      confirm: async () => confirmWebsiteStart(id),
      back: async () => backWebsiteStart(id),
      close: async () => closeWebsiteStart(id),
    });

  const stops = new Set<() => void>();
  const until = (ready: () => boolean) =>
    new Promise<void>((resolve) => {
      if (ready()) {
        resolve();
        return;
      }
      const stop = subscribe(() => {
        if (!ready()) return;
        stop();
        stops.delete(stop);
        resolve();
      });
      stops.add(stop);
    });

  const ended = new Promise<never>((_, reject) => {
    const abort = () => reject(new Error("The website disconnected"));
    signal.addEventListener("abort", abort, { once: true });
    stops.add(() => signal.removeEventListener("abort", abort));
    answerClose = () =>
      reject(
        refused(
          "You closed the swap in the wallet extension, so this website did not start it.",
          null,
        ),
      );
    answerStop = () =>
      reject(new Error("The wallet engine stopped before the swap started"));
  });
  ended.catch(() => {});
  const answered = () =>
    new Promise<Addresses>((resolve) => {
      answerConfirm = () => {
        answerConfirm = null;
        resolve(addresses());
      };
    });
  const wentBack = () =>
    new Promise<true>((resolve) => {
      answerBack = () => {
        answerBack = null;
        resolve(true);
      };
    });

  let answer = answered();
  try {
    show("details");
    await Promise.race([focus(), ended]);
    for (;;) {
      const chosen = await Promise.race([answer, ended]);
      if (funded() === null) {
        show("checking");
        await Promise.race([until(() => funded() !== null), ended]);
      }
      if (funded() !== true) {
        checkAmount();
        show("deposit");
        const back = await Promise.race([
          until(() => funded() === true).then(() => false),
          wentBack(),
          ended,
        ]);
        answerBack = null;
        if (back) {
          answer = answered();
          show("details");
          continue;
        }
      }
      checkAmount();
      answerClose = null;
      show("starting");
      await Promise.race([start(chosen), ended]);
      return;
    }
  } finally {
    for (const stop of stops) stop();
    answerConfirm = null;
    answerBack = null;
    answerClose = null;
    answerStop = null;
    publish(null);
  }
}
