import { createAction, type UnknownAction } from "@reduxjs/toolkit";

export const WALLET_UI_PORT = "moksha-wallet-ui";

export type WalletUiOwnerMessage =
  | {
      type: "state";
      slices: Record<string, string>;
      ack: number;
    }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; error: string; name?: string }
  | { type: "logs"; id: number; update: WalletUiLogUpdate }
  | { type: "restarting" };

export type WalletUiClientMessage =
  | { type: "state-received" }
  | { type: "action"; seq: number; action: UnknownAction }
  | { type: "call"; id: number; name: string; args: unknown[] }
  | { type: "observe-logs"; id: number }
  | { type: "unobserve-logs"; id: number };

export type WalletUiLogUpdate =
  { retained: string[] } | { appended: string[] } | { failure: string };

export const walletUiStateReceived =
  createAction<Record<string, unknown>>("walletUi/state");

export const WALLET_UI_LOCAL = "walletUiLocal";
