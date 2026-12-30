import { createAction, type UnknownAction } from "@reduxjs/toolkit";

export type WalletUiHostMessage =
  | {
      type: "state";
      slices: Record<string, string>;
      ack: number;
    }
  | { type: "state-unavailable" }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; error: string; name?: string }
  | { type: "restarting" };

export type WalletUiClientMessage =
  | { type: "state-received" }
  | { type: "action"; seq: number; action: UnknownAction }
  | { type: "file-received"; id: number }
  | { type: "call"; id: number; name: string; args: unknown[] };

export const walletUiStateReceived =
  createAction<Record<string, unknown>>("walletUi/state");

export const WALLET_UI_LOCAL = "walletUiLocal";
