import type { UnknownAction } from "@reduxjs/toolkit";
import type { EngineDeath } from "@/protocol/engineLifecycle";
import { engineDeathReceived } from "@/state/engineSlice";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import { WALLET_UI_PORT } from "@/extension/platform/walletTab";
import {
  ENGINE_BUSY,
  engineBusyError,
  reportEngineBusy,
} from "@/engine-client/engineBusy";
import {
  WALLET_UI_LOCAL,
  walletUiStateReceived,
  type WalletUiClientMessage,
  type WalletUiHostMessage,
} from "@/protocol/walletUiProtocol";
import {
  isFileLink,
  packFile,
  releaseFile,
  unpackFile,
} from "@/protocol/portFile";

const CONNECT_DEADLINE_MS = 15_000;
const CONNECT_RETRY_MS = 250;
const RESTART_DISCONNECT_MS = 2_000;
const RESTARTED_CHECK_MS = 2_000;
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
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let nextId = 0;
  let latest: Record<string, unknown> = {};
  const waiting: WalletUiClientMessage[] = [];
  const calls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnectReason: string | undefined;
  const startupTimer = setTimeout(startupTimedOut, CONNECT_DEADLINE_MS);

  const local = (action: UnknownAction): UnknownAction => ({
    ...action,
    meta: { [WALLET_UI_LOCAL]: true },
  });

  let cancelReply: (() => void) | undefined;

  function retirePort() {
    cancelReply?.();
    port = null;
  }

  async function startupTimedOut() {
    clearTimeout(retryTimer);
    const current = port;
    retirePort();
    const unanswered = current
      ? "The wallet did not send its initial state in time."
      : `The extension's background page did not answer: ${disconnectReason ?? "the connection closed"}`;
    let failure: string | null;
    try {
      current?.disconnect();
      failure = await startupFailure();
    } catch (error) {
      fail({
        reason: `${unanswered} (${error instanceof Error ? error.message : String(error)})`,
        connectionLost: true,
      });
      setTimeout(reloadOnceBack, RESTARTED_CHECK_MS);
      return;
    }
    fail(
      failure === null
        ? { reason: unanswered, connectionLost: true }
        : { reason: `The wallet engine failed to start: ${failure}` },
    );
    setTimeout(reloadOnceBack, RESTARTED_CHECK_MS);
  }

  function reloadOnceBack() {
    let probe: ReturnType<Runtime["connect"]>;
    try {
      probe = runtime.connect({ name: WALLET_UI_PORT });
    } catch {
      setTimeout(reloadOnceBack, RESTARTED_CHECK_MS);
      return;
    }
    probe.onMessage.addListener((message) => {
      if ((message as unknown as WalletUiHostMessage).type === "state") reload();
    });
    probe.onDisconnect.addListener(() =>
      setTimeout(reloadOnceBack, RESTARTED_CHECK_MS),
    );
  }

  function fail(death: EngineDeath) {
    const { reason } = death;
    if (failed !== null) return;
    clearTimeout(startupTimer);
    failed = reason;
    waiting.length = 0;
    for (const call of calls.values()) call.reject(new Error(reason));
    calls.clear();
    dispatch(local(engineDeathReceived(death)));
  }

  function send(message: WalletUiClientMessage) {
    if (failed !== null) throw new Error(failed);
    if (!connected || port === null) {
      waiting.push(message);
      return;
    }
    post(port, message);
  }

  function post(open: ExtensionPort, message: WalletUiClientMessage) {
    try {
      if (message.type === "action") message.seq = seq + 1;
      open.postMessage(message);
      if (message.type === "action") seq = message.seq;
    } catch (error) {
      const failure = new Error(
        `The wallet tab could not send its ${message.type}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      if (message.type !== "call") throw failure;
      calls.get(message.id)?.reject(failure);
      calls.delete(message.id);
    }
  }

  function stopSync(error: unknown) {
    const current = port;
    retirePort();
    try {
      current?.disconnect();
    } catch {
    }
    if (restartTimer === undefined)
      fail({ reason: String(error), connectionLost: true });
  }

  function restartConfirmed() {
    clearTimeout(startupTimer);
    reloading = true;
    if (restartTimer !== undefined || port === null) return;
    restartTimer = setTimeout(() => {
      retirePort();
      reload();
    }, RESTART_DISCONNECT_MS);
  }

  function receive(message: WalletUiHostMessage) {
    if (message.type === "state-unavailable") {
      stopSync("The wallet could not send its state to this window.");
      return;
    }
    if (message.type === "state") {
      if (!connected) {
        connected = true;
        console.info("Wallet tab connected to background page");
        try {
          for (const queued of waiting.splice(0)) post(port!, queued);
        } catch (error) {
          stopSync(error);
          return;
        }
      }
      for (const [key, value] of Object.entries(message.slices))
        latest[key] = JSON.parse(value);
      if (message.ack === seq && Object.keys(latest).length > 0) {
        clearTimeout(startupTimer);
        const state = latest;
        latest = {};
        dispatch(local(walletUiStateReceived(state)));
      }
      const current = port;
      const answer = () => {
        if (cancelReply !== cancel) return;
        cancel();
        if (failed !== null || port !== current || !current) return;
        try {
          post(current, { type: "state-received" });
        } catch (error) {
          stopSync(error);
        }
      };
      const frame = requestAnimationFrame(answer);
      const timer = setTimeout(answer, HIDDEN_TAB_STATE_MS);
      const cancel = () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        cancelReply = undefined;
      };
      cancelReply = cancel;
      return;
    }
    if (message.type === "restarting") {
      restartConfirmed();
      return;
    }
    const call = calls.get(message.id);
    if (call === undefined) return;
    calls.delete(message.id);
    if (message.type === "result") {
      if (isFileLink(message.value)) void receiveFile(message.id, message.value, call);
      else call.resolve(message.value);
    } else {
      const error =
        message.name === ENGINE_BUSY
          ? engineBusyError(message.error)
          : new Error(message.error);
      reportEngineBusy(error);
      call.reject(error);
    }
  }

  async function receiveFile(
    id: number,
    link: unknown,
    call: { resolve: (value: unknown) => void; reject: (error: Error) => void },
  ) {
    const from = port;
    try {
      call.resolve(await unpackFile(link));
    } catch (error) {
      call.reject(error instanceof Error ? error : new Error(String(error)));
    }
    if (port !== from || from === null) return;
    try {
      post(from, { type: "file-received", id });
    } catch (error) {
      stopSync(error);
    }
  }

  function open() {
    const current = runtime.connect({ name: WALLET_UI_PORT });
    port = current;
    current.onMessage.addListener((message) => {
      if (port === current) receive(message as unknown as WalletUiHostMessage);
    });
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      retirePort();
      if (reloading) {
        clearTimeout(startupTimer);
        clearTimeout(restartTimer);
        reload();
        return;
      }
      if (!connected) {
        disconnectReason = current.error?.message;
        retryTimer = setTimeout(open, CONNECT_RETRY_MS);
        return;
      }
      fail({
        reason: "This window lost its connection to the wallet.",
        connectionLost: true,
      });
      setTimeout(reloadOnceBack, RESTARTED_CHECK_MS);
    });
  }
  open();

  function call(name: string, args: unknown[]): Promise<unknown> {
    const packed = args.map(packFile);
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      calls.set(id, { resolve, reject });
      try {
        send({ type: "call", id, name, args: packed });
      } catch (error) {
        calls.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }).finally(() => packed.forEach(releaseFile));
  }

  return {
    forward(action: UnknownAction) {
      send({ type: "action", seq: 0, action });
    },
    call,
    connectionLost: () => failed !== null,
    async reloadOwner(
      name: "reloadEngine" | "closeWallet" | "restartInRecovery" | "startAfterStoreLoss",
    ) {
      reloading = true;
      try {
        await call(name, []);
        restartConfirmed();
      } catch (error) {
        reloading = false;
        throw error;
      }
    },
  };
}
