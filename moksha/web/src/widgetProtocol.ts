import type {
  WebsiteCaptchaRequest,
  WebsiteCaptchaResult,
} from "@/protocol/captcha";
import type { SiteMaker } from "@/makerConfig";
import type { Theme } from "gui-shared/store";

export const WIDGET_PORT = "moksha-widget";
export const WIDGET_PAGE = "widget.html";
export const WIDGET_REGISTER = "moksha-widget-register";
export const WIDGET_HEIGHT = "moksha-widget-height";

export const WIDGET_RETRY = "moksha-widget-retry";
export const WIDGET_READY = "moksha-widget-ready";
export const WIDGET_REFUSED = "moksha-widget-refused";
export const WIDGET_PORT_CLOSED = "moksha-widget-closed";

export const VERIFY_GREEN = "#2e7d32";

export const FAILED_RED = "#b3261e";

export const WIDGET_THEMES = [
  "light",
  "dark",
] as const satisfies readonly `${Theme}`[];
export type WidgetTheme = (typeof WIDGET_THEMES)[number];

export const WIDGET_NONCE = /^[0-9a-f]{32}$/;

export const WIDGET_PENDING_LIMIT = 32;
export const WIDGET_MESSAGE_LIMIT = 32_768;
export const CAPTCHA_TOKEN_LIMIT = 16_384;

export interface WidgetSite {
  maker: Pick<SiteMaker, "address">;
  amount?: string;
  background?: string;
  theme?: WidgetTheme;
  captchaUrl: string;
}

export type WidgetMessage =
  | { type: "hello"; nonce: string }
  | { type: "listen" }
  | { type: "command"; id: string; command: unknown }
  | { type: "captcha-result"; result: WebsiteCaptchaResult }
  | { type: "open-wallet" }
  | { type: "open-swap"; swap_id: string }
  | { type: "cancel-setup" }
  | { type: "verify-widget" }
  | { type: "resize"; height: number };

export type WidgetHostMessage =
  | ({ type: "ready" } & WidgetSite)
  | { type: "event"; data: string }
  | { type: "done"; id: string; command: string }
  | { type: "rejected"; id: string; error: string; kind: unknown }
  | { type: "captcha"; request: WebsiteCaptchaRequest }
  | { type: "captcha-dismiss"; nonce: string }
  | { type: "verify"; active: boolean };
