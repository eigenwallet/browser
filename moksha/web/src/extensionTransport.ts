import {
  clearWebsiteCaptchas,
  dismissWebsiteCaptcha,
  receiveWebsiteCaptcha,
} from "./websiteCaptcha";
import {
  setExtensionConnection,
  type ExtensionConnection,
} from "./extensionConnection";
import type { CommandRequest } from "gui-shared/models";
import packageJson from "../package.json";

export const usesExtension = import.meta.env.VITE_FIREFOX_EXTENSION !== true;
const network =
  import.meta.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet";
let session = crypto.randomUUID();
function post(message: object) {
  window.postMessage(
    {
      channel: "moksha-page",
      network,
      session,
      buildCommit: import.meta.env.VITE_GIT_COMMIT,
      ...message,
    },
    location.origin,
  );
}
function build(version: unknown, commit: unknown): string {
  if (typeof commit !== "string") {
    return "an unknown build";
  }
  if (typeof version !== "string") {
    return `build ${commit.slice(0, 12)}`;
  }
  return `v${version} (${commit.slice(0, 12)})`;
}

export function openExtensionWallet(): void {
  post({ type: "open" });
}

const openFailureListeners = new Set<() => void>();
export function subscribeExtensionOpenFailure(listener: () => void) {
  openFailureListeners.add(listener);
  return () => {
    openFailureListeners.delete(listener);
  };
}
export function reconnectExtension(): void {
  post({ type: "connect" });
}

export class ExtensionTransport {
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  private closed = false;
  private connected = false;
  private hasSnapshot = false;
  private lastSeen = Date.now();
  private lastTick = Date.now();
  private timer: ReturnType<typeof setInterval>;
  constructor() {
    window.addEventListener("message", this.receive);
    this.timer = setInterval(() => {
      const now = Date.now();
      if (now - this.lastTick >= 4_000) this.lastSeen = now;
      this.lastTick = now;
      if (now - this.lastSeen >= 6_000) this.status({ state: "unavailable" });
      post({ type: "probe" });
    }, 2_000);
    post({ type: "connect" });
  }
  private emit(data: object) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    );
  }
  private status(status: ExtensionConnection) {
    const missingSnapshot = status.state === "connected" && !this.hasSnapshot;
    if (missingSnapshot) status = { state: "connecting" };
    if (
      missingSnapshot ||
      (this.hasSnapshot &&
        status.state !== "connected" &&
        status.state !== "engine_stopped")
    ) {
      post({ type: "disconnect" });
      session = crypto.randomUUID();
      this.hasSnapshot = false;
      post({ type: "probe" });
    }
    this.connected = status.state === "connected";
    if (!this.connected) clearWebsiteCaptchas();
    if (setExtensionConnection(status))
      this.emit({ extensionConnection: status });
  }
  private receive = (event: MessageEvent) => {
    const message = event.data;
    if (
      this.closed ||
      event.source !== window ||
      event.origin !== location.origin ||
      message?.channel !== "moksha-extension" ||
      message.network !== network ||
      message.session !== session
    )
      return;
    this.lastSeen = Date.now();
    if (message.buildCommit !== import.meta.env.VITE_GIT_COMMIT) {
      this.status({
        state: "update_required",
        update: {
          installed: build(message.buildVersion, message.buildCommit),
          expected: build(packageJson.version, import.meta.env.VITE_GIT_COMMIT),
        },
      });
      return;
    }
    if (message.type === "available") {
      this.emit({ extensionDetected: true });
      return;
    }
    if (message.type === "open-failed") {
      for (const listener of openFailureListeners) listener();
      return;
    }
    if (message.type === "status") {
      if (
        [
          "checking",
          "unavailable",
          "permission_required",
          "permission_pending",
          "wallet_closed",
          "connecting",
          "connected",
          "engine_stopped",
          "update_required",
          "error",
        ].includes(message.state)
      )
        this.status({
          state: message.state,
          ...(typeof message.error === "string"
            ? { detail: message.error }
            : {}),
        });
      return;
    }
    if (message.type === "error" || message.type === "disconnected") {
      this.status({
        state: message.type === "disconnected" ? "wallet_closed" : "error",
        detail: message.error,
      });
      return;
    }
    if (message.type === "captcha") {
      try {
        receiveWebsiteCaptcha(message.request, (result) =>
          post({ type: "captcha-result", result }),
        );
      } catch (error) {
        this.status({ state: "error", detail: String(error) });
      }
      return;
    }
    if (message.type === "captcha-dismiss") {
      dismissWebsiteCaptcha(message.nonce);
      return;
    }
    if (message.type === "event") {
      const payload = JSON.parse(message.data);
      if (payload.extensionSnapshot) {
        this.hasSnapshot = true;
        const { lifecycle } = payload.extensionSnapshot.browserTaker;
        const death = lifecycle.phase === "dead" ? lifecycle.death : null;
        this.status(
          death
            ? { state: "engine_stopped", detail: death.reason }
            : { state: "connected" },
        );
      }
      this.onmessage?.(new MessageEvent("message", { data: message.data }));
    } else if (message.type === "done") {
      this.emit({
        channelName: "CommandDone",
        event: { request_id: message.id, command: message.command },
      });
    } else if (message.type === "rejected") {
      this.emit({
        commandRejected: {
          request_id: message.id,
          error: message.error,
          kind: message.kind,
        },
      });
    }
  };
  postMessage(request: CommandRequest) {
    if (this.closed || !this.connected)
      throw new Error(
        "The extension is not connected. Your request was not sent.",
      );
    post({ type: "command", id: request.request_id, command: request.command });
  }
  terminate() {
    if (this.closed) return;
    this.closed = true;
    clearWebsiteCaptchas();
    clearInterval(this.timer);
    window.removeEventListener("message", this.receive);
    post({ type: "disconnect" });
  }
}
