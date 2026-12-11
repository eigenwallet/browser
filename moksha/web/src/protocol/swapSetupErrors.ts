import { SwapSetupErrorKind } from "gui-shared/models";

export type SwapSetupErrorAction = "start" | "amount" | "open-extension";

export interface SwapSetupErrorView {
  kind: SwapSetupErrorKind;
  details: string | null;
}

export const SWAP_SETUP_ERROR_COPY: Record<
  SwapSetupErrorKind,
  { title: string; body: string; action: SwapSetupErrorAction | null }
> = {
  [SwapSetupErrorKind.MakerUnavailable]: {
    title: "The maker is not available",
    body: "The maker did not answer, does not take swaps now, or has not sent a price yet. Try again in a moment.",
    action: "start",
  },
  [SwapSetupErrorKind.MakerIncompatible]: {
    title: "This maker does not work with this wallet",
    body: "The maker uses a different network, or its data did not pass the wallet's checks. Choose another maker.",
    action: null,
  },
  [SwapSetupErrorKind.AmountNotAccepted]: {
    title: "The maker cannot swap this amount",
    body: "The amount is outside the maker's limits, the maker does not have enough Monero, or today's fees do not fit it. Try a different amount.",
    action: "amount",
  },
  [SwapSetupErrorKind.InsufficientBitcoin]: {
    title: "Not enough Bitcoin",
    body: "The wallet cannot pay this amount and the network fee. Use a smaller amount, or add Bitcoin.",
    action: "amount",
  },
  [SwapSetupErrorKind.CaptchaFailed]: {
    title: "The CAPTCHA check failed",
    body: "The answer was not accepted, or the check ran out of time. Try again.",
    action: "start",
  },
  [SwapSetupErrorKind.InvalidAddress]: {
    title: "An address is not valid",
    body: "The Monero or Bitcoin refund address does not work on this network. Check it in the wallet extension.",
    action: "open-extension",
  },
  [SwapSetupErrorKind.WalletBusy]: {
    title: "The wallet is busy",
    body: "Another swap is being set up, or the wallet is being replaced. Finish that in the wallet extension, then try again.",
    action: "open-extension",
  },
  [SwapSetupErrorKind.OfferExpired]: {
    title: "The offer ran out of time",
    body: "You have 90 seconds to answer an offer. Try again for a new one.",
    action: "start",
  },
  [SwapSetupErrorKind.SetupInterrupted]: {
    title: "The setup was interrupted",
    body: "The maker did not confirm the swap in time, or the wallet restarted during the setup. Try again.",
    action: "start",
  },
  [SwapSetupErrorKind.ExtensionDisconnected]: {
    title: "The connection to the extension was lost",
    body: "The extension may still be running this swap. Check it before you start another one.",
    action: "open-extension",
  },
  [SwapSetupErrorKind.NoMoneroNode]: {
    title: "No Monero node is set",
    body: "The wallet needs a Monero node to make a swap. Open the wallet extension, add a node in its settings, then try again.",
    action: "open-extension",
  },
  [SwapSetupErrorKind.StorageNotDurable]: {
    title: "The wallet could not be saved",
    body: "The browser could not save the wallet storage before the Bitcoin lock. Free some disk space, then try again.",
    action: "start",
  },
  [SwapSetupErrorKind.Other]: {
    title: "The swap could not start",
    body: "Something went wrong before the swap started. Try again.",
    action: "start",
  },
};

export const SWAP_SETUP_ERROR_ACTION_LABEL: Record<
  SwapSetupErrorAction,
  string
> = {
  start: "Try again",
  amount: "Change amount",
  "open-extension": "Open extension",
};

export class EngineCommandError extends Error {
  constructor(
    message: string,
    readonly kind: SwapSetupErrorKind | null,
  ) {
    super(message);
  }
}

export function errorKind(error: unknown): SwapSetupErrorKind | null {
  return error instanceof EngineCommandError
    ? error.kind
    : SwapSetupErrorKind.Other;
}

export function swapSetupErrorView(error: unknown): SwapSetupErrorView | null {
  const kind = errorKind(error);
  if (kind === null) return null;
  return {
    kind,
    details: error instanceof Error ? error.message : String(error),
  };
}

export function parseSwapSetupErrorKind(
  value: unknown,
): SwapSetupErrorKind | null {
  if (value == null) return null;
  return Object.values<unknown>(SwapSetupErrorKind).includes(value)
    ? (value as SwapSetupErrorKind)
    : SwapSetupErrorKind.Other;
}

export class WebsiteRequestRefused extends EngineCommandError {
  constructor(
    message: string,
    kind: SwapSetupErrorKind | null = SwapSetupErrorKind.Other,
  ) {
    super(message, kind);
  }
}
