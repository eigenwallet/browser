import type { UnknownAction } from "@reduxjs/toolkit";
import { extensionApi, type ExtensionPort } from "@/shared/lib/extensionApi";
import { fromWalletUi, WALLET_UI_PORT } from "@/extension/platform/walletTab";
import {
  type WalletUiClientMessage,
  type WalletUiHostMessage,
} from "@/protocol/walletUiProtocol";
import {
  isFileLink,
  packFile,
  releaseFile,
  unpackFile,
} from "@/protocol/portFile";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WalletUiCalls = Record<string, (...args: any[]) => unknown>;

export function installWalletUiPort(
  started: Promise<{ walletUi: Pick<WalletUiHost, "serve"> }>,
  api = extensionApi(),
) {
  api.runtime.onConnect.addListener((port) => {
    if (port.name !== WALLET_UI_PORT) return;
    if (!fromWalletUi(port.sender, api)) {
      port.disconnect();
      return;
    }
    let disconnected = false;
    port.onDisconnect.addListener(() => {
      disconnected = true;
    });
    started.then(
      ({ walletUi }) => {
        if (!disconnected) walletUi.serve(port);
      },
      () => {
        if (!disconnected) port.disconnect();
      },
    );
  });
}

export type WalletUiHost = ReturnType<typeof createWalletUiHost>;

export function createWalletUiHost({
  store,
  calls,
  onFirstConnection,
}: {
  store: {
    getState(): object;
    dispatch(action: UnknownAction): unknown;
    subscribe(listener: () => void): () => void;
  };
  calls: WalletUiCalls;
  onFirstConnection?: () => () => void;
}) {
  let onLastDisconnect: (() => void) | undefined;
  const restartNotices = new Set<() => void>();
  let restarting = false;

  function stopTakingChanges() {
    restarting = true;
  }

  function serve(port: ExtensionPort) {
    if (restarting) {
      port.disconnect();
      return;
    }
    let closed = false;
    let ack = 0;
    let sentAck = -1;
    let sent: Record<string, unknown> = {};
    let queued = false;
    let stateInFlight = false;
    const files = new Map<number, unknown>();
    const release = (id: number) => {
      releaseFile(files.get(id));
      files.delete(id);
    };
    const post = (message: WalletUiHostMessage) => {
      if (closed) return;
      try {
        port.postMessage(message);
      } catch (error) {
        if (message.type === "result") {
          release(message.id);
          post({
            type: "error",
            id: message.id,
            error: `The wallet finished the request but could not send the result. ${error instanceof Error ? error.message : String(error)}`,
          });
          return;
        }
        console.error("A wallet tab's connection closed", error);
        close();
      }
    };
    const publish = () => {
      queued = false;
      if (closed || stateInFlight) return;
      const state = store.getState() as Record<string, unknown>;
      try {
        const slices: Record<string, string> = {};
        for (const [key, value] of Object.entries(state)) {
          if (sent[key] === value) continue;
          slices[key] = JSON.stringify(value);
        }
        sent = { ...state };
        if (Object.keys(slices).length === 0 && ack === sentAck) return;
        port.postMessage({ type: "state", slices, ack } satisfies WalletUiHostMessage);
        sentAck = ack;
        stateInFlight = true;
      } catch {
        if (sentAck !== -1) {
          close();
          return;
        }
        post({ type: "state-unavailable" });
        detach();
      }
    };
    const schedule = () => {
      if (queued || closed || stateInFlight) return;
      queued = true;
      queueMicrotask(publish);
    };
    const unsubscribeStore = store.subscribe(schedule);
    const announce = () => post({ type: "restarting" });
    restartNotices.add(announce);
    if (restartNotices.size === 1) onLastDisconnect = onFirstConnection?.();
    const detach = () => {
      if (closed) return;
      closed = true;
      sent = {};
      for (const id of [...files.keys()]) release(id);
      restartNotices.delete(announce);
      if (restartNotices.size === 0) {
        onLastDisconnect?.();
        onLastDisconnect = undefined;
      }
      unsubscribeStore();
    };
    const close = () => {
      detach();
      try {
        port.disconnect();
      } catch {
      }
    };
    port.onDisconnect.addListener(detach);
    port.onMessage.addListener((raw) => {
      if (closed) return;
      const message = raw as unknown as WalletUiClientMessage;
      if (message.type === "state-received") {
        stateInFlight = false;
        schedule();
        return;
      }
      if (message.type === "action") {
        if (restarting) return;
        if (message.seq !== ack + 1) {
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
      if (message.type === "file-received") {
        release(message.id);
        return;
      }
      if (message.type === "call") {
        const { id } = message;
        void call(message.name, message.args).then(
          (result) => {
            if (closed) return;
            const value = packFile(result);
            if (isFileLink(value)) files.set(id, value);
            post({ type: "result", id, value });
          },
          (error: unknown) =>
            post({
              type: "error",
              id,
              error: error instanceof Error ? error.message : String(error),
              name: error instanceof Error ? error.name : undefined,
            }),
        );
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
    if (!args.some(isFileLink)) return calls[name](...args);
    return calls[name](...(await Promise.all(args.map(unpackFile))));
  }

  return {
    serve,
    stopTakingChanges,
    announceRestart() {
      stopTakingChanges();
      for (const announce of restartNotices) announce();
    },
  };
}
