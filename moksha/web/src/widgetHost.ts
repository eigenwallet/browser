import type { EngineWorker } from "@/background/engineConnection";
import { extensionCaptchas } from "@/extension/captcha/connectedCaptcha";
import {
  BitcoinLockEstimatePurpose,
  type BitcoinLockAmountEstimate,
  type BitcoinWalletStatus,
  type Command,
  type WalletReady,
} from "gui-shared/models";
import { extensionApi, type ExtensionPort } from "@/shared/lib/extensionApi";
import {
  checkMakerAmount,
  publicEngineError,
  websiteCommand,
} from "@/state/extensionProtocol";
import {
  websiteCaptchaChallenges,
  widgetEngineMessage,
  widgetSnapshot,
  type WidgetSource,
} from "@/state/widgetSnapshot";
import { websiteQuote, websiteSwapFunded } from "@/features/swap-setup/swapAmount";
import {
  bitcoinLockEstimateWanted,
  sameEstimateInput,
  type BitcoinLockState,
} from "@/state/bitcoinLockSlice";
import { errorKind, WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import { awaitWebsiteStart } from "@/extension/website-control/websiteStart";
import type { UnknownAction } from "@reduxjs/toolkit";
import {
  connectedWebsites,
  connectedWebsitesChanged,
  selectSetupSite,
  websiteStartChanged,
  type WebsiteMaker,
  type WebsitesState,
} from "@/state/websitesSlice";
import { selectPreRunStartFlow, type TerminalSwapDriverTransition } from "@/state/swapsSlice";
import { swapSetupError, type SwapCardsState } from "@/state/swapCardsSlice";
import { makerPeerId, type SiteMaker } from "@/makerConfig";
import type { SwapOrigins } from "@/swapOrigins";
import {
  WIDGET_HEIGHT,
  WIDGET_MESSAGE_LIMIT,
  WIDGET_PORT_CLOSED,
  WIDGET_READY,
  WIDGET_PENDING_LIMIT,
  type WidgetHostMessage,
  type WidgetMessage,
  type WidgetTheme,
} from "@/widgetProtocol";

export interface SiteFilter {
  origin?: string;
}

export interface WidgetRegistration {
  nonce: string;
  origin: string;
  privateWindow: boolean;
  tabId: number;
  network: string;
  maker: SiteMaker;
  amount?: string;
  background?: string;
  theme?: WidgetTheme;
  captchaUrl: string;
}

export interface WidgetVerification {
  origin: string;
  network: string;
  maker: {
    label: string;
    address: string;
    peerId: string;
    routes: string[];
    quoteUrl?: string;
  };
}

export interface VerifyPopup {
  opened: () => void;
  closed: () => void;
}

export function createWidgetHost({
  worker,
  state,
  subscribe,
  dispatch,
  execute,
  moneroNodes,
  reportFailure,
  focusPrompt,
  openWallet,
  openSwap,
  cancelSetup,
  verifyWidget,
  swapAddresses,
  origins,
}: {
  worker: EngineWorker;
  state: () => WidgetSource & {
    websites: WebsitesState;
    swapCards: SwapCardsState;
    bitcoinLock: BitcoinLockState;
  };
  subscribe: (listener: () => void) => () => void;
  dispatch: (action: UnknownAction) => void;
  execute: (command: Command) => Promise<void>;
  moneroNodes: () => string[];
  reportFailure: (origin: string | null, error: unknown) => void;
  focusPrompt: () => Promise<unknown>;
  openWallet: () => Promise<unknown>;
  openSwap: (swapId: string) => Promise<unknown>;
  cancelSetup: (origin: string, privateWindow: boolean) => Promise<unknown>;
  verifyWidget: (
    widget: WidgetVerification,
    privateWindow: boolean,
    popup: VerifyPopup,
  ) => Promise<unknown>;
  swapAddresses: () => {
    monero_receive_address: string;
    bitcoin_refund_address: string | undefined;
  };
  origins: SwapOrigins;
}) {
  const api = extensionApi();
  const syncCaptchas = () =>
    extensionCaptchas.sync(
      websiteCaptchaChallenges(state().captcha),
      (request_id, token) =>
        execute({ cmd: "resolve_captcha", args: { request_id, token } }),
    );
  subscribe(syncCaptchas);
  syncCaptchas();
  const clients = new Map<(retry: boolean) => void, string>();
  const connections = new Set<{ origin: string; maker: WebsiteMaker }>();
  const publishConnections = () =>
    dispatch(connectedWebsitesChanged(connectedWebsites(connections)));
  const websiteConnected = (origin: string, maker: WebsiteMaker) => {
    const connection = { origin, maker };
    connections.add(connection);
    publishConnections();
    return () => {
      connections.delete(connection);
      publishConnections();
    };
  };

  function serve(port: ExtensionPort, registration: WidgetRegistration) {
    const { origin, privateWindow, tabId, network, maker } = registration;
    const routes = maker.addresses ?? [maker.address];
    const makerPeer = makerPeerId(maker);
    let closed = false;
    let listening = false;
    const lifetime = new AbortController();
    const pending = new Set<string>();
    const send = (message: WidgetHostMessage) => {
      if (!closed) port.postMessage(message);
    };

    let opened: { fingerprint: string; token: string } | null = null;
    const walletToken = ({ fingerprint }: WalletReady) => {
      if (opened?.fingerprint !== fingerprint)
        opened = { fingerprint, token: crypto.randomUUID() };
      return opened.token;
    };
    let lastStatus: BitcoinWalletStatus | null = null;
    let revision = 0;
    const bitcoinRevision = (status: BitcoinWalletStatus) => {
      if (status !== lastStatus) {
        lastStatus = status;
        revision += 1;
      }
      return revision;
    };
    const estimates = new Set<string>();

    let queued = false;
    const oldStops = new WeakSet<TerminalSwapDriverTransition>();
    let previous: string | null = null;
    const publish = () => {
      if (!listening) return;
      const current = state();
      const data = JSON.stringify({
        widgetSnapshot: widgetSnapshot(current, {
          makerPeer,
          ownsSwap: (swapId) => {
            if (!origins.startedOn(swapId, origin, privateWindow)) return false;
            const { drivers, progress } = current.swaps;
            const stop = drivers[swapId]?.terminal;
            if (!stop || !swapSetupError(drivers[swapId], progress[swapId]))
              return true;
            if (previous === null && current.swapCards.dismissedCards[swapId])
              oldStops.add(stop);
            return !oldStops.has(stop);
          },
          walletToken,
          bitcoinRevision,
        }),
      });
      if (data === previous) return;
      previous = data;
      send({ type: "event", data });
    };
    const unsubscribe = subscribe(() => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!closed) publish();
      });
    });
    const onEvent = ({ data }: MessageEvent) => {
      if (!listening || typeof data !== "string") return;
      const message = widgetEngineMessage(data, {
        makerAddress: maker.address,
        makerPeer,
        ownsEstimate: (queryId) => estimates.has(queryId),
      });
      if (message !== null) send({ type: "event", data: message });
    };
    worker.addEventListener("message", onEvent);
    const captchaSite = extensionCaptchas.createClient(
      (message) => send(message as WidgetHostMessage),
      () => close(true),
    );
    const disconnectWebsite = websiteConnected(origin, {
      label: maker.label,
      peerId: makerPeer,
    });

    const close = (retry?: boolean) => {
      if (closed) return;
      closed = true;
      disconnectWebsite();
      lifetime.abort();
      unsubscribe();
      captchaSite.disconnect();
      worker.removeEventListener("message", onEvent);
      clients.delete(close);
      port.disconnect();
      if (retry !== undefined)
        void tellPage({ type: WIDGET_PORT_CLOSED, retry });
    };
    clients.set(close, origin);
    port.onDisconnect.addListener(() => close());

    const startSwap = async (command: Command) => {
      const flows = () => state().swaps.startFlows;
      const before = new Set(Object.keys(flows()));
      await execute(command);
      const started = Object.entries(flows()).filter(
        ([flowId]) => !before.has(flowId),
      );
      if (started.length !== 1)
        throw new Error(
          `The engine reported ${started.length} new swaps for one start`,
        );
      const saved = origins.record(
        started[0][1].swap_id,
        origin,
        privateWindow,
      );
      publish();
      saved.catch((error: unknown) =>
        reportFailure(privateWindow ? null : origin, error),
      );
    };

    const run = async (input: unknown) => {
      const command = websiteCommand(input, moneroNodes(), maker);
      if (closed) throw new Error("The website disconnected");
      if (command.cmd === "estimate_bitcoin_lock") {
        const queryId = command.args.query_id;
        estimates.add(queryId);
        try {
          await execute(command);
        } finally {
          estimates.delete(queryId);
        }
        return command.cmd;
      }
      if (command.cmd !== "start_swap") {
        await execute(command);
        return command.cmd;
      }
      const { enteredSats } = command;
      const totalInput = {
        type: "Entered",
        content: { entered_sats: enteredSats },
      } as const;
      const Entered = BitcoinLockEstimatePurpose.Entered;
      const estimate = () => {
        const lock = state().bitcoinLock;
        const status = lock.bitcoinLockEstimateStatus[Entered];
        if (status.type === "failed")
          throw new Error(
            `Could not estimate the network fee: ${status.error}`,
          );
        const current = lock.bitcoinLockEstimates[Entered];
        return current?.entered_sats === enteredSats ? current : null;
      };
      const lockToSend = (
        answer: BitcoinLockAmountEstimate,
        status: BitcoinWalletStatus,
      ) => Math.min(answer.lock_sats, status.max_giveable_sats);
      let asked = false;
      let ownRequest: string | null = null;
      await awaitWebsiteStart({
        origin,
        privateWindow,
        maker: { label: maker.label, peerId: makerPeer },
        enteredSats,
        funded: () => {
          const current = state();
          const status = current.wallet.bitcoin;
          if (status === null) return null;
          const lock = current.bitcoinLock;
          const slot = lock.bitcoinLockEstimateStatus[Entered];
          const foreign =
            slot.type === "pending" &&
            ownRequest !== null &&
            slot.request_id !== ownRequest;
          if (
            !asked ||
            foreign ||
            !sameEstimateInput(
              lock.bitcoinLockEstimateInputs[Entered],
              totalInput,
            )
          ) {
            asked = true;
            ownRequest = null;
            dispatch(
              bitcoinLockEstimateWanted({
                purpose: Entered,
                input: totalInput,
              }),
            );
            const own = state().bitcoinLock.bitcoinLockEstimateStatus[Entered];
            ownRequest = own.type === "pending" ? own.request_id : null;
            return null;
          }
          if (lock.bitcoinLockEstimateStatus[Entered].type === "failed")
            return false;
          const answer = estimate();
          if (answer === null) return null;
          const quote = websiteQuote(current.maker.quotes[makerPeer]);
          if (quote === undefined) return null;
          return websiteSwapFunded(answer, status, quote);
        },
        checkAmount: () => {
          const answer = estimate();
          if (answer === null)
            throw new Error("The network fee of the swap is not estimated");
          const { wallet, maker } = state();
          const status = wallet.bitcoin;
          const quote = websiteQuote(maker.quotes[makerPeer]);
          const lock =
            status !== null &&
            quote !== undefined &&
            websiteSwapFunded(answer, status, quote)
              ? lockToSend(answer, status)
              : answer.lock_sats;
          checkMakerAmount(routes, lock, maker.quotes);
        },
        addresses: swapAddresses,
        start: async (addresses) => {
          const answer = estimate();
          const status = state().wallet.bitcoin;
          if (answer === null || status === null)
            throw new Error(
              "The wallet or the fee estimate changed at the start",
            );
          await startSwap({
            cmd: command.cmd,
            args: {
              ...command.args,
              btc_sats: lockToSend(answer, status),
              ...addresses,
              website_origin: origin,
            },
          });
        },
        subscribe,
        signal: lifetime.signal,
        focus: focusPrompt,
        busy: () => {
          const current = state();
          return (
            current.engine.lifecycle.phase !== "dead" &&
            (selectPreRunStartFlow(current) !== null ||
              selectSetupSite(current) !== null)
          );
        },
        refused: (reason, kind) => new WebsiteRequestRefused(reason, kind),
        show: (start) => dispatch(websiteStartChanged(start)),
      });
      return command.cmd;
    };

    const receiveCommand = (id: unknown, command: unknown) => {
      if (
        !listening ||
        typeof id !== "string" ||
        id.length > 100 ||
        pending.has(id) ||
        pending.size >= WIDGET_PENDING_LIMIT
      ) {
        close(true);
        return;
      }
      pending.add(id);
      run(command)
        .then(
          (done) => send({ type: "done", id, command: done }),
          (error: unknown) => {
            reportFailure(privateWindow ? null : origin, error);
            send({
              type: "rejected",
              id,
              error:
                error instanceof WebsiteRequestRefused
                  ? error.message
                  : publicEngineError(String(error)),
              kind: errorKind(error),
            });
          },
        )
        .finally(() => pending.delete(id));
    };

    const verify = () => {
      let open = false;
      verifyWidget(
        {
          origin,
          network,
          maker: {
            label: maker.label,
            address: maker.address,
            peerId: makerPeer,
            routes,
            ...(maker.quoteUrl === undefined
              ? {}
              : { quoteUrl: maker.quoteUrl }),
          },
        },
        privateWindow,
        {
          opened: () => {
            open = true;
            send({ type: "verify", active: true });
          },
          closed: () => {
            if (!open) return;
            open = false;
            send({ type: "verify", active: false });
          },
        },
      ).catch((error: unknown) =>
        reportFailure(privateWindow ? null : origin, error),
      );
    };

    const tellPage = (message: object) =>
      api.tabs
        .sendMessage(
          tabId,
          { ...message, widget: registration.nonce },
          { frameId: 0 },
        )
        .catch((error: unknown) =>
          reportFailure(privateWindow ? null : origin, error),
        );

    const receiveHeight = (height: unknown) => {
      if (typeof height !== "number" || !Number.isFinite(height)) {
        close(true);
        return;
      }
      void tellPage({ type: WIDGET_HEIGHT, height });
    };

    port.onMessage.addListener((raw) => {
      if (closed) return;
      let size: number;
      try {
        size = JSON.stringify(raw).length;
      } catch {
        close(true);
        return;
      }
      if (size > WIDGET_MESSAGE_LIMIT) {
        close(true);
        return;
      }
      const message = raw as WidgetMessage;
      switch (message.type) {
        case "listen":
          if (listening) {
            close(true);
            return;
          }
          listening = true;
          publish();
          void tellPage({ type: WIDGET_READY });
          return;
        case "command":
          return receiveCommand(message.id, message.command);
        case "captcha-result":
          captchaSite.receive(message.result);
          return;
        case "resize":
          return receiveHeight(message.height);
        case "open-wallet":
          openWallet().catch((error: unknown) =>
            reportFailure(privateWindow ? null : origin, error),
          );
          return;
        case "open-swap":
          if (
            typeof message.swap_id !== "string" ||
            !origins.startedOn(message.swap_id, origin, privateWindow)
          ) {
            close(true);
            return;
          }
          openSwap(message.swap_id).catch((error: unknown) =>
            reportFailure(privateWindow ? null : origin, error),
          );
          return;
        case "cancel-setup":
          cancelSetup(origin, privateWindow).catch((error: unknown) =>
            reportFailure(privateWindow ? null : origin, error),
          );
          return;
        case "verify-widget":
          return verify();
        default:
          close(true);
      }
    });

    send({
      type: "ready",
      maker: { address: maker.address },
      ...(registration.amount !== undefined
        ? { amount: registration.amount }
        : {}),
      ...(registration.background !== undefined
        ? { background: registration.background }
        : {}),
      ...(registration.theme !== undefined
        ? { theme: registration.theme }
        : {}),
      captchaUrl: registration.captchaUrl,
    });
    captchaSite.connect();
  }

  function closeSites({ origin }: SiteFilter = {}) {
    for (const [close, widgetOrigin] of clients) {
      if (origin === undefined || origin === widgetOrigin) close(false);
    }
  }

  return { serve, closeSites };
}
