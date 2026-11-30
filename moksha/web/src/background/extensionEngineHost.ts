import { extensionCaptchas } from "@/extension/captcha/connectedCaptcha";
import type { UnknownAction } from "@reduxjs/toolkit";
import type { Command } from "gui-shared/models";
import { extensionApi, type ExtensionMessage } from "@/shared/lib/extensionApi";
import {
  checkMakerAmount,
  publicEngineMessage,
  publicEngineError,
  websiteCommand,
  type ExtensionSnapshot,
} from "@/state/extensionProtocol";
import { lockFitsWallet } from "@/features/swap-setup/swapAmount";
import { approveWebsiteControl } from "@/extension/website-control/websiteControl";
import { errorKind, WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import { awaitWebsiteStart } from "@/extension/website-control/websiteStart";
import {
  connectedWebsitesChanged,
  websiteRequestReceived,
  websiteReviewChanged,
  websiteStartChanged,
  type ConnectedWebsite,
} from "@/state/websitesSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

export interface SiteFilter {
  origin?: string;
  privateWindow?: boolean;
}

export function createExtensionEngineHost({
  worker,
  snapshot,
  subscribe,
  dispatch,
  execute,
  moneroNodes,
  reportFailure,
  focusPrompt,
  swapAddresses,
}: {
  worker: Worker;
  snapshot: () => ExtensionSnapshot;
  subscribe: (listener: () => void) => () => void;
  dispatch: (action: UnknownAction) => void;
  execute: (command: Command) => Promise<void>;
  moneroNodes: () => string[];
  reportFailure: (origin: string | null, error: unknown) => void;
  focusPrompt: () => Promise<unknown>;
  swapAddresses: () => {
    monero_receive_address: string;
    bitcoin_refund_address: string | undefined;
  };
}) {
  const api = extensionApi();
  const syncCaptchas = () =>
    extensionCaptchas.sync(
      snapshot().captcha.captchaChallenges,
      (request_id, token) =>
        execute({ cmd: "resolve_captcha", args: { request_id, token } }),
    );
  subscribe(syncCaptchas);
  syncCaptchas();
  const clients = new Map<
    () => void,
    { origin: string; privateWindow: boolean }
  >();
  const connections = new Set<ConnectedWebsite>();
  const publishConnections = () =>
    dispatch(
      connectedWebsitesChanged([
        ...new Map(
          [...connections].map((site) => [
            `${site.privateWindow}:${site.origin}`,
            site,
          ]),
        ).values(),
      ]),
    );
  const websiteConnected = (origin: string, privateWindow: boolean) => {
    const connection = { origin, privateWindow };
    connections.add(connection);
    publishConnections();
    return () => {
      connections.delete(connection);
      publishConnections();
    };
  };

  function attach(message: ExtensionMessage): Promise<{ ready: true }> {
    const { origin, network, session, tabId } = message;
    const privateWindow = message.privateWindow === true;
    if (
      network !== BUILD_NETWORK ||
      typeof origin !== "string" ||
      typeof session !== "string" ||
      !Number.isInteger(tabId)
    ) {
      return Promise.reject(new Error("Invalid authorized website connection"));
    }
    const port = api.tabs.connect(tabId!, {
      name: "moksha-wallet",
      frameId: 0,
    });
    let connected = false;
    let disconnectWebsite: (() => void) | undefined;
    let closed = false;
    const lifetime = new AbortController();
    const pending = new Set<string>();
    const send = (message: unknown) => {
      if (!closed) port.postMessage(message);
    };
    const captchaSite = extensionCaptchas.createClient(send, () =>
      port.disconnect(),
    );
    let queued = false;
    let previous: string | null = null;
    const publish = () => {
      const data = JSON.stringify({ extensionSnapshot: snapshot() });
      if (data === previous) return;
      previous = data;
      send({ type: "event", data });
    };
    const unsubscribe = subscribe(() => {
      if (!connected || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!closed) publish();
      });
    });
    const onEvent = ({ data }: MessageEvent) => {
      if (typeof data !== "string" || !connected) return;
      const message = publicEngineMessage(data);
      if (message !== null) send({ type: "event", data: message });
    };
    worker.addEventListener("message", onEvent);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(
          new Error(
            "The website changed or disconnected before its wallet connection was ready",
          ),
        );
        close();
      }, 10_000);
      const close = () => {
        if (closed) return;
        closed = true;
        connected = false;
        disconnectWebsite?.();
        clearTimeout(timeout);
        lifetime.abort();
        captchaSite.disconnect();
        unsubscribe();
        worker.removeEventListener("message", onEvent);
        clients.delete(close);
        port.disconnect();
        reject(new Error("The website disconnected"));
      };
      clients.set(close, {
        origin,
        privateWindow,
      });
      port.onDisconnect.addListener(close);
      port.onMessage.addListener((message) => {
        if (closed) return;
        if (message.type === "ready" && !connected) {
          connected = true;
          disconnectWebsite = websiteConnected(origin, privateWindow);
          captchaSite.connect();
          clearTimeout(timeout);
          publish();
          resolve({ ready: true });
          return;
        }
        if (!connected) return;
        if (message?.type === "captcha-result") {
          captchaSite.receive(message.result);
          return;
        }
        if (message?.type !== "command") return;
        const id = message.id;
        let size: number;
        try {
          size = JSON.stringify(message).length;
        } catch {
          close();
          return;
        }
        if (
          typeof id !== "string" ||
          id.length > 100 ||
          pending.has(id) ||
          pending.size >= 32 ||
          size > 32_768
        ) {
          close();
          return;
        }
        pending.add(id);
        void (async () => {
          try {
            const command = websiteCommand(message.command, moneroNodes());
            dispatch(websiteRequestReceived());
            if (closed) throw new Error("The website disconnected");
            if (
              command.cmd === "cancel_swap" ||
              command.cmd === "resume_swap"
            ) {
              await approveWebsiteControl(
                origin,
                command,
                lifetime.signal,
                focusPrompt,
                (review) => dispatch(websiteReviewChanged(review)),
              );
            }
            if (command.cmd === "start_swap") {
              const lockSats = command.args.btc_sats;
              await awaitWebsiteStart({
                origin,
                lockSats,
                funded: () => {
                  const status = snapshot().wallet.bitcoin;
                  return status === null
                    ? null
                    : lockFitsWallet(lockSats, status);
                },
                checkAmount: () =>
                  checkMakerAmount(
                    command.args.maker,
                    lockSats,
                    snapshot().maker.quotes,
                  ),
                addresses: swapAddresses,
                start: (addresses) =>
                  execute({
                    ...command,
                    args: {
                      ...command.args,
                      ...addresses,
                      website_origin: origin,
                    },
                  }),
                subscribe,
                signal: lifetime.signal,
                focus: focusPrompt,
                refused: (reason, kind) =>
                  new WebsiteRequestRefused(reason, kind),
                show: (start) => dispatch(websiteStartChanged(start)),
              });
            } else {
              await execute(command);
            }
            send({ type: "done", id, command: command.cmd });
          } catch (error) {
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
          } finally {
            pending.delete(id);
          }
        })();
      });
      send({
        type: "attach",
        origin,
        network,
        session,
        buildCommit: import.meta.env.VITE_GIT_COMMIT,
      });
    });
  }

  function closeSites({ origin, privateWindow }: SiteFilter = {}) {
    for (const [close, site] of clients) {
      if (
        origin === undefined ||
        (origin === site.origin && privateWindow === site.privateWindow)
      )
        close();
    }
  }

  return { attach, closeSites };
}
