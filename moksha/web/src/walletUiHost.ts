import type { UnknownAction } from "@reduxjs/toolkit";
import { extensionApi, type ExtensionPort } from "./extensionApi";
import { fromWalletTab } from "./walletTab";
import type { LogUpdate } from "./logStore";
import {
  WALLET_UI_PORT,
  type WalletUiClientMessage,
  type WalletUiExtras,
  type WalletUiOwnerMessage,
} from "./walletUiProtocol";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WalletUiCalls = Record<string, (...args: any[]) => unknown>;

export function installWalletUiHost({
  store,
  extras,
  subscribeExtras,
  calls,
  observeLogs,
}: {
  store: {
    getState(): object;
    dispatch(action: UnknownAction): unknown;
    subscribe(listener: () => void): () => void;
  };
  extras: () => WalletUiExtras;
  subscribeExtras: (listener: () => void) => () => void;
  calls: WalletUiCalls;
  observeLogs: (listener: (update: LogUpdate) => void) => () => void;
}) {
  const api = extensionApi();
  const restartNotices = new Set<() => void>();
  api.runtime.onConnect.addListener((port) => {
    if (port.name !== WALLET_UI_PORT) return;
    if (!fromWalletTab(port.sender, api)) {
      port.disconnect();
      return;
    }
    serve(port);
  });

  function serve(port: ExtensionPort) {
    let closed = false;
    let ack = 0;
    let sentAck = -1;
    let sent: Record<string, unknown> = {};
    let sentExtras = "";
    let queued = false;
    const logs = new Map<number, () => void>();
    const post = (message: WalletUiOwnerMessage) => {
      if (closed) return;
      try {
        port.postMessage(message);
      } catch (error) {
        console.error("A wallet tab's connection closed", error);
        close();
      }
    };
    const publish = () => {
      queued = false;
      if (closed) return;
      const state = store.getState() as Record<string, unknown>;
      const slices: Record<string, string> = {};
      for (const [key, value] of Object.entries(state)) {
        if (sent[key] === value) continue;
        slices[key] = JSON.stringify(value);
      }
      sent = { ...state };
      const current = extras();
      const encoded = JSON.stringify(current);
      const changedExtras = encoded !== sentExtras;
      sentExtras = encoded;
      if (Object.keys(slices).length === 0 && !changedExtras && ack === sentAck)
        return;
      sentAck = ack;
      post({
        type: "state",
        slices,
        extras: changedExtras ? current : null,
        ack,
      });
    };
    const schedule = () => {
      if (queued || closed) return;
      queued = true;
      queueMicrotask(publish);
    };
    const unsubscribeStore = store.subscribe(schedule);
    const unsubscribeExtras = subscribeExtras(schedule);
    const announce = () => post({ type: "restarting" });
    restartNotices.add(announce);
    const close = () => {
      if (closed) return;
      closed = true;
      restartNotices.delete(announce);
      unsubscribeStore();
      unsubscribeExtras();
      for (const stop of logs.values()) stop();
      logs.clear();
    };
    port.onDisconnect.addListener(close);
    port.onMessage.addListener((raw) => {
      if (closed) return;
      const message = raw as unknown as WalletUiClientMessage;
      if (message.type === "action") {
        if (message.seq !== ack + 1) {
          port.disconnect();
          close();
          return;
        }
        ack = message.seq;
        try {
          store.dispatch(message.action);
        } finally {
          schedule();
        }
        return;
      }
      if (message.type === "call") {
        void call(message.name, message.args).then(
          (value) => post({ type: "result", id: message.id, value }),
          (error: unknown) =>
            post({
              type: "error",
              id: message.id,
              error: error instanceof Error ? error.message : String(error),
              name: error instanceof Error ? error.name : undefined,
            }),
        );
        return;
      }
      if (message.type === "observe-logs") {
        if (logs.has(message.id)) return;
        logs.set(
          message.id,
          observeLogs((update) =>
            post({
              type: "logs",
              id: message.id,
              update:
                "failure" in update
                  ? { failure: update.failure.message }
                  : update,
            }),
          ),
        );
        return;
      }
      if (message.type === "unobserve-logs") {
        logs.get(message.id)?.();
        logs.delete(message.id);
      }
    });
    publish();
  }

  async function call(name: unknown, args: unknown) {
    if (
      typeof name !== "string" ||
      !Object.hasOwn(calls, name) ||
      !Array.isArray(args)
    )
      throw new Error(`The extension has no wallet call ${String(name)}`);
    return await calls[name](...args);
  }

  return {
    announceRestart() {
      for (const announce of restartNotices) announce();
    },
  };
}
