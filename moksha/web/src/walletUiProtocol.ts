import { createAction, type UnknownAction } from "@reduxjs/toolkit";
import type { WebsiteControlRequest } from "./websiteControl";
import type { WebsiteStartRequest } from "./websiteStart";
import type { ConnectedWebsite } from "./extensionConnections";
import type { CaptchaStatus } from "./connectedCaptcha";
import type { CrashSnapshot } from "./engineCrashes";

export const WALLET_UI_PORT = "moksha-wallet-ui";

export interface WalletUiExtras {
  websiteControl: WebsiteControlRequest | null;
  websiteStart: WebsiteStartRequest | null;
  connectedSites: readonly ConnectedWebsite[];
  websiteRequests: number;
  captchas: readonly CaptchaStatus[];
  crashes: CrashSnapshot;
  recovery: boolean;
}

export type WalletUiOwnerMessage =
  | {
      type: "state";
      slices: Record<string, string>;
      extras: WalletUiExtras | null;
      ack: number;
    }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; error: string; name?: string }
  | { type: "logs"; id: number; update: WalletUiLogUpdate }
  | { type: "restarting" };

export type WalletUiClientMessage =
  | { type: "action"; seq: number; action: UnknownAction }
  | { type: "call"; id: number; name: string; args: unknown[] }
  | { type: "observe-logs"; id: number }
  | { type: "unobserve-logs"; id: number };

export type WalletUiLogUpdate =
  { retained: string[] } | { appended: string[] } | { failure: string };

export const walletUiStateReceived =
  createAction<Record<string, unknown>>("walletUi/state");

export const WALLET_UI_LOCAL = "walletUiLocal";
