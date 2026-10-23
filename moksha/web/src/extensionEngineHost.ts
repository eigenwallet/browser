import { extensionCaptchas } from "./connectedCaptcha";
import type { Command } from "gui-shared/models";
import { extensionApi, type ExtensionMessage } from "./extensionApi";
import {
  publicEngineMessage,
  PRIVATE_ENGINE_ERROR,
  websiteCommand,
  type ExtensionSnapshot,
} from "./extensionProtocol";
import { approveWebsiteControl } from "./websiteControl";
import { websiteRequestReceived } from "./extensionActivity";
import { websiteConnected } from "./extensionConnections";

export function installExtensionEngineHost({
  worker,
  snapshot,
  subscribe,
  execute,
  moneroNodes,
  reportFailure,
}: {
  worker: Worker;
  snapshot: () => ExtensionSnapshot;
  subscribe: (listener: () => void) => () => void;
  execute: (command: Command) => Promise<void>;
  moneroNodes: () => string[];
  reportFailure: (origin: string | null, error: unknown) => void;
}) {
  const api = extensionApi();
  const syncCaptchas = () =>
    extensionCaptchas.sync(
      snapshot().browserTaker.captchaChallenges,
      (request_id, token) =>
        execute({ cmd: "resolve_captcha", args: { request_id, token } }),
    );
  subscribe(syncCaptchas);
  syncCaptchas();
  const clients = new Map<
    () => void,
    { origin: string; privateWindow: boolean }
  >();
  const fromBackground = (sender: {
    id?: string;
    url?: string;
    tab?: unknown;
  }) =>
    sender.id === api.runtime.id &&
    sender.tab === undefined &&
    sender.url?.startsWith(api.runtime.getURL("")) === true;

  function attach(message: ExtensionMessage): Promise<{ ready: true }> {
    const { origin, network, session, tabId } = message;
    const privateWindow = message.privateWindow === true;
    if (
      network !== snapshot().browserTaker.network ||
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
            websiteRequestReceived();
            if (closed) throw new Error("The website disconnected");
            if (
              command.cmd === "start_swap" ||
              command.cmd === "cancel_swap" ||
              command.cmd === "resume_swap"
            ) {
              await approveWebsiteControl(
                origin,
                command,
                lifetime.signal,
                () => api.runtime.sendMessage({ type: "moksha-focus-wallet" }),
              );
            }
            await execute(command);
            send({ type: "done", id, command: command.cmd });
          } catch (error) {
            reportFailure(privateWindow ? null : origin, error);
            send({
              type: "rejected",
              id,
              error: PRIVATE_ENGINE_ERROR,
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

  api.runtime.onMessage.addListener((message, sender) => {
    if (!fromBackground(sender)) return undefined;
    if (message?.type === "moksha-host-ready")
      return Promise.resolve({ ready: true });
    if (message?.type === "moksha-attach-site") return attach(message);
    if (message?.type === "moksha-close-sites") {
      for (const [close, site] of clients) {
        if (
          message.origin === undefined ||
          (message.origin === site.origin &&
            message.privateWindow === site.privateWindow)
        )
          close();
      }
      return Promise.resolve({ ok: true });
    }
    return undefined;
  });
}
