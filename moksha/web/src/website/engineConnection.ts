import type { UnknownAction } from "@reduxjs/toolkit";
import type { CommandRequest } from "gui-shared/models";
import {
  extensionConnectionChanged,
  type ExtensionConnection,
} from "@/state/engineSlice";
import {
  websiteCaptchaDelivered,
  websiteCaptchaDismissed,
  websiteCaptchasCleared,
} from "@/state/captchaSlice";
import type {
  EngineChannel,
  EngineMessageHandler,
} from "@/engine-client/engineConnection";
import {
  extensionOpenFailed,
  extensionSession,
  EXTENSION_NETWORK,
  postToExtension as post,
  renewExtensionSession,
} from "@/engine-client/extensionTransport";
import packageJson from "../../package.json";
import {
  clearWebsiteCaptchas,
  dismissWebsiteCaptcha,
  receiveWebsiteCaptcha,
} from "./websiteCaptcha";

function build(version: unknown, commit: unknown): string {
  if (typeof commit !== "string") {
    return "an unknown build";
  }
  if (typeof version !== "string") {
    return `build ${commit.slice(0, 12)}`;
  }
  return `v${version} (${commit.slice(0, 12)})`;
}

export class ExtensionTransport implements EngineChannel {
  readonly kind = "channel";
  private handler: EngineMessageHandler | null = null;
  private closed = false;
  private connected = false;
  private hasSnapshot = false;
  private connection: ExtensionConnection = { state: "checking" };
  private lastSeen = Date.now();
  private lastTick = Date.now();
  private timer: ReturnType<typeof setInterval>;
  constructor(private readonly dispatch: (action: UnknownAction) => void) {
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
  private clearCaptchas() {
    clearWebsiteCaptchas();
    this.dispatch(websiteCaptchasCleared());
  }
  private emit(data: object) {
    this.handler?.message(JSON.stringify(data));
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
      renewExtensionSession();
      this.hasSnapshot = false;
      post({ type: "probe" });
    }
    this.connected = status.state === "connected";
    if (!this.connected) this.clearCaptchas();
    const current = this.connection;
    if (
      current.state === status.state &&
      current.detail === status.detail &&
      current.update?.installed === status.update?.installed
    )
      return;
    this.connection = status;
    this.dispatch(extensionConnectionChanged(status));
    this.emit({ extensionConnection: status });
  }
  private receive = (event: MessageEvent) => {
    const message = event.data;
    if (
      this.closed ||
      event.source !== window ||
      event.origin !== location.origin ||
      message?.channel !== "moksha-extension" ||
      message.network !== EXTENSION_NETWORK ||
      message.session !== extensionSession()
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
    if (message.type === "available") return;
    if (message.type === "open-failed") {
      extensionOpenFailed();
      return;
    }
    if (message.type === "status") {
      if (
        [
          "checking",
          "unavailable",
          "permission_required",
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
        const request = receiveWebsiteCaptcha(message.request, (result) =>
          post({ type: "captcha-result", result }),
        );
        this.dispatch(websiteCaptchaDelivered(request));
      } catch (error) {
        this.status({ state: "error", detail: String(error) });
      }
      return;
    }
    if (message.type === "captcha-dismiss") {
      if (typeof message.nonce !== "string") return;
      dismissWebsiteCaptcha(message.nonce);
      this.dispatch(websiteCaptchaDismissed(message.nonce));
      return;
    }
    if (message.type === "event") {
      const payload = JSON.parse(message.data);
      if (payload.extensionSnapshot) {
        this.hasSnapshot = true;
        const { lifecycle } = payload.extensionSnapshot.engine;
        const death = lifecycle.phase === "dead" ? lifecycle.death : null;
        this.status(
          death
            ? { state: "engine_stopped", detail: death.reason }
            : { state: "connected" },
        );
      }
      this.handler?.message(message.data);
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
  onMessage(handler: EngineMessageHandler) {
    this.handler = handler;
  }
  send(request: CommandRequest) {
    if (this.closed || !this.connected)
      throw new Error(
        "The extension is not connected. Your request was not sent.",
      );
    post({ type: "command", id: request.request_id, command: request.command });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearCaptchas();
    clearInterval(this.timer);
    window.removeEventListener("message", this.receive);
    post({ type: "disconnect" });
  }
}
