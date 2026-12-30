import { ENSURE_OFFSCREEN } from "../chrome/protocol";
import type { CommandRequest } from "gui-shared/models";
import type { WidgetChannel } from "@/engine-client/engineConnection";
import { store } from "@/state/store";
import {
  websiteCaptchaDelivered,
  websiteCaptchaDismissed,
  websiteCaptchasCleared,
} from "@/state/captchaSlice";
import {
  clearWebsiteCaptchas,
  dismissWebsiteCaptcha,
  receiveWebsiteCaptcha,
} from "@/website/websiteCaptcha";
import { extensionApi, type ExtensionPort } from "@/shared/lib/extensionApi";
import {
  WIDGET_PORT,
  type WidgetHostMessage,
  type WidgetMessage,
  type WidgetSite,
} from "@/widgetProtocol";

export type WidgetConnection =
  | { state: "connected" }
  | { state: "closed"; detail: string };

export const WIDGET_CLOSED =
  "The connection to the Eigenwallet extension closed.";

let connection: WidgetConnection = { state: "closed", detail: WIDGET_CLOSED };
const listeners = new Set<() => void>();
export const widgetConnectionSnapshot = () => connection;
export function subscribeWidgetConnection(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: WidgetConnection) {
  connection = next;
  for (const listener of listeners) listener();
}

let verifying = false;
const verifyListeners = new Set<() => void>();
export const widgetVerifyingSnapshot = () => verifying;
export function subscribeWidgetVerifying(listener: () => void) {
  verifyListeners.add(listener);
  return () => {
    verifyListeners.delete(listener);
  };
}
function publishVerifying(next: boolean) {
  if (verifying === next) return;
  verifying = next;
  for (const listener of verifyListeners) listener();
}

class WidgetTransport implements WidgetChannel {
  readonly kind = "widget";
  private handler: ((data: string) => void) | null = null;
  private handshake: {
    accept: (site: WidgetSite) => void;
    refuse: (error: Error) => void;
  } | null;
  readonly site: Promise<WidgetSite>;

  constructor(
    private readonly port: ExtensionPort,
    nonce: string,
  ) {
    this.handshake = null;
    this.site = new Promise((accept, refuse) => {
      this.handshake = { accept, refuse };
    });
    port.onMessage.addListener((message) => {
      try {
        this.receive(message as WidgetHostMessage);
      } catch (error: unknown) {
        this.fail(error instanceof Error ? error.message : String(error));
      }
    });
    port.onDisconnect.addListener(() => this.closed());
    port.postMessage({ type: "hello", nonce } satisfies WidgetMessage);
  }

  onMessage(handler: (data: string) => void) {
    if (this.handler !== null)
      throw new Error("The widget's engine already reads the port");
    this.handler = handler;
    if (connection.state === "connected") this.post({ type: "listen" });
  }

  send(request: CommandRequest) {
    this.post({
      type: "command",
      id: request.request_id,
      command: request.command,
    });
  }

  fail(reason: string) {
    if (this.handshake !== null) {
      const { refuse } = this.handshake;
      this.handshake = null;
      this.port.disconnect();
      refuse(new Error(reason));
      return;
    }
    if (connection.state === "closed") return;
    this.port.disconnect();
    this.closed(reason);
  }

  private deliver(data: string) {
    if (this.handler === null)
      throw new Error(
        "The wallet sent an engine message before the widget listened",
      );
    this.handler(data);
  }

  private receive(message: WidgetHostMessage) {
    if (this.handshake === null && connection.state === "closed") return;
    if (this.handshake !== null) {
      if (message.type !== "ready")
        throw new Error("The wallet did not start with the widget handshake");
      site = {
        maker: { address: String(message.maker.address) },
        ...(message.amount !== undefined
          ? { amount: String(message.amount) }
          : {}),
        ...(message.background !== undefined
          ? { background: String(message.background) }
          : {}),
        ...(message.theme !== undefined ? { theme: message.theme } : {}),
        captchaUrl: String(message.captchaUrl),
      };
      const { accept } = this.handshake;
      this.handshake = null;
      publish({ state: "connected" });
      accept(site);
      return;
    }
    switch (message.type) {
      case "event":
        return this.deliver(message.data);
      case "done":
        return this.deliver(
          JSON.stringify({
            channelName: "CommandDone",
            event: { request_id: message.id, command: message.command },
          }),
        );
      case "rejected":
        return this.deliver(
          JSON.stringify({
            commandRejected: {
              request_id: message.id,
              error: message.error,
              kind: message.kind,
            },
          }),
        );
      case "captcha": {
        const request = receiveWebsiteCaptcha(
          JSON.parse(JSON.stringify(message.request)),
          (result) => this.post({ type: "captcha-result", result }),
        );
        store.dispatch(websiteCaptchaDelivered(request));
        return;
      }
      case "captcha-dismiss":
        dismissWebsiteCaptcha(message.nonce);
        store.dispatch(websiteCaptchaDismissed(message.nonce));
        return;
      case "verify":
        if (typeof message.active !== "boolean")
          throw new Error(
            "The wallet sent a verification state without a value",
          );
        publishVerifying(message.active);
        return;
      case "ready":
        throw new Error("The wallet sent a second widget handshake");
    }
  }

  private closed(detail = WIDGET_CLOSED) {
    if (this.handshake !== null) {
      const { refuse } = this.handshake;
      this.handshake = null;
      refuse(new Error("The Eigenwallet extension refused this widget"));
      return;
    }
    if (connection.state === "closed") return;
    publish({ state: "closed", detail });
    publishVerifying(false);
    clearWebsiteCaptchas();
    store.dispatch(websiteCaptchasCleared());
    if (this.handler !== null)
      this.handler(JSON.stringify({ widgetConnection: connection }));
  }

  post(message: WidgetMessage) {
    if (connection.state !== "connected") throw new Error(WIDGET_CLOSED);
    try {
      this.port.postMessage(message);
    } catch {
      this.closed();
      throw new Error(WIDGET_CLOSED);
    }
  }
}

let transport: WidgetTransport | null = null;
let site: WidgetSite | null = null;

export function widgetSite(): WidgetSite {
  if (site === null)
    throw new Error("The widget asked for its website before it connected");
  return site;
}

async function walletPresent(): Promise<boolean> {
  if (chrome.offscreen?.hasDocument) return chrome.offscreen.hasDocument();
  const owners = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  return owners.length > 0;
}

export function connectWidget(
  nonce: string,
  api: Pick<ReturnType<typeof extensionApi>, "runtime"> = extensionApi(),
): Promise<{ site: WidgetSite; engine: WidgetChannel }> {
  if (transport !== null) throw new Error("The widget is already connected");
  const port = api.runtime.connect({ name: WIDGET_PORT });
  const opened = new WidgetTransport(port, nonce);
  transport = opened;
  window.addEventListener("pagehide", (event) => {
    if (event.isTrusted && event.persisted) opened.fail(WIDGET_CLOSED);
  });
  if (import.meta.env.VITE_EXTENSION_BROWSER === "chrome") {
    port.onDisconnect.addListener(async () => {
      try {
        if (site === null && (await walletPresent())) return;
        await api.runtime.sendMessage({ type: ENSURE_OFFSCREEN });
      } catch (error) {
        console.warn("Could not request the wallet", error);
      }
    });
  }
  return opened.site.then((site) => ({ site, engine: opened }));
}

function widgetTransport(): WidgetTransport {
  if (transport === null)
    throw new Error("The widget sent a message before it connected");
  return transport;
}

export function openWallet(): void {
  widgetTransport().post({ type: "open-wallet" });
}

export function openWidgetSwap(swapId: string): void {
  widgetTransport().post({ type: "open-swap", swap_id: swapId });
}

export function cancelWidgetSetup(): void {
  widgetTransport().post({ type: "cancel-setup" });
}

export function verifyWidget(): void {
  widgetTransport().post({ type: "verify-widget" });
}

export function reportWidgetHeight(height: number): void {
  if (connection.state !== "connected") return;
  widgetTransport().post({ type: "resize", height });
}
