import type { UnknownAction } from "@reduxjs/toolkit";
import { engineDeathReceived } from "@/state/engineSlice";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import {
  ENGINE_BUSY,
  engineBusyError,
  reportEngineBusy,
} from "@/engine-client/engineBusy";
import {
  WALLET_UI_LOCAL,
  WALLET_UI_PORT,
  walletUiStateReceived,
  type WalletUiClientMessage,
  type WalletUiLogUpdate,
  type WalletUiOwnerMessage,
} from "@/protocol/walletUiProtocol";

const CONNECT_DEADLINE_MS = 15_000;
const CONNECT_RETRY_MS = 250;
const HIDDEN_TAB_STATE_MS = 1_000;

interface Runtime {
  connect(options: { name: string }): ExtensionPort & {
    error?: { message?: string } | null;
  };
}

export function connectWalletUi({
  runtime,
  dispatch,
  reload,
  startupFailure,
}: {
  runtime: Runtime;
  dispatch: (action: UnknownAction) => void;
  reload: () => void;
  startupFailure: () => Promise<string | null>;
}) {
  let port: ReturnType<Runtime["connect"]> | null = null;
  let connected = false;
  let failed: string | null = null;
  let reloading = false;
  let seq = 0;
  let nextId = 0;
  let latest: Record<string, unknown> = {};
  const waiting: WalletUiClientMessage[] = [];
  const calls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const logObservers = new Map<number, (update: WalletUiLogUpdate) => void>();
  const deadline = Date.now() + CONNECT_DEADLINE_MS;

  const local = (action: UnknownAction): UnknownAction => ({
    ...action,
    meta: { [WALLET_UI_LOCAL]: true },
  });

  function fail(reason: string) {
    if (failed !== null) return;
    failed = reason;
    for (const call of calls.values()) call.reject(new Error(reason));
    calls.clear();
    for (const observer of logObservers.values()) observer({ failure: reason });
    logObservers.clear();
    dispatch(local(engineDeathReceived({ reason })));
  }

  function send(message: WalletUiClientMessage) {
    if (failed !== null) throw new Error(failed);
    if (message.type === "action") message.seq = ++seq;
    if (!connected || port === null) {
      waiting.push(message);
      return;
    }
    port.postMessage(message);
  }

  function receive(message: WalletUiOwnerMessage) {
    if (message.type === "state") {
      if (!connected) {
        connected = true;
        for (const queued of waiting.splice(0)) port!.postMessage(queued);
      }
      for (const [key, value] of Object.entries(message.slices))
        latest[key] = JSON.parse(value);
      if (message.ack === seq && Object.keys(latest).length > 0) {
        const state = latest;
        latest = {};
        dispatch(local(walletUiStateReceived(state)));
      }
      const current = port;
      let answered = false;
      const answer = () => {
        if (answered) return;
        answered = true;
        if (failed === null && port === current)
          current?.postMessage({ type: "state-received" });
      };
      requestAnimationFrame(answer);
      setTimeout(answer, HIDDEN_TAB_STATE_MS);
      return;
    }
    if (message.type === "restarting") {
      reloading = true;
      return;
    }
    if (message.type === "logs") {
      logObservers.get(message.id)?.(message.update);
      return;
    }
    const call = calls.get(message.id);
    if (call === undefined) return;
    calls.delete(message.id);
    if (message.type === "result") call.resolve(message.value);
    else {
      const error =
        message.name === ENGINE_BUSY
          ? engineBusyError(message.error)
          : new Error(message.error);
      reportEngineBusy(error);
      call.reject(error);
    }
  }

  function open() {
    const current = runtime.connect({ name: WALLET_UI_PORT });
    port = current;
    current.onMessage.addListener((message) => {
      if (port === current) receive(message as unknown as WalletUiOwnerMessage);
    });
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = null;
      if (reloading) {
        reload();
        return;
      }
      if (!connected && Date.now() < deadline) {
        seq = 0;
        for (const message of waiting)
          if (message.type === "action") message.seq = ++seq;
        setTimeout(open, CONNECT_RETRY_MS);
        return;
      }
      if (connected) {
        fail(
          "The extension's background page stopped. Reload this tab to reconnect.",
        );
        return;
      }
      const unanswered = `The extension's background page did not answer: ${current.error?.message ?? "the connection closed"}`;
      startupFailure().then(
        (error) =>
          fail(
            error === null
              ? unanswered
              : `The wallet engine failed to start: ${error}`,
          ),
        (error: unknown) =>
          fail(
            `${unanswered} (${error instanceof Error ? error.message : String(error)})`,
          ),
      );
    });
  }
  open();

  function call(name: string, args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      calls.set(id, { resolve, reject });
      try {
        send({ type: "call", id, name, args });
      } catch (error) {
        calls.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  return {
    forward(action: UnknownAction) {
      send({ type: "action", seq: 0, action });
    },
    call,
    connectionLost: () => failed !== null,
    observeLogs(listener: (update: WalletUiLogUpdate) => void) {
      if (failed !== null) {
        listener({ failure: failed });
        return () => {};
      }
      const id = ++nextId;
      logObservers.set(id, listener);
      try {
        send({ type: "observe-logs", id });
      } catch (error) {
        logObservers.delete(id);
        listener({
          failure: error instanceof Error ? error.message : String(error),
        });
        return () => {};
      }
      return () => {
        if (!logObservers.delete(id) || failed !== null) return;
        send({ type: "unobserve-logs", id });
      };
    },
    async reloadOwner(
      name: "reloadEngine" | "closeWallet" | "restartInRecovery",
    ) {
      reloading = true;
      try {
        await call(name, []);
      } catch (error) {
        reloading = false;
        throw error;
      }
    },
  };
}
