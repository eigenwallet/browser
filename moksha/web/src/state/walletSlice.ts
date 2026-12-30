import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import {
  type BitcoinNetwork,
  type BitcoinWalletStatus,
  type Command,
  WalletOperationKind,
  type WalletOperationOutcome,
  type WalletReady,
  type WalletSetupRequest,
  type WalletSetupResponse,
  WalletSetupRoute,
} from "gui-shared/models";
import { isWidget } from "@/extension/platform/extensionRole";
import { onEngine } from "@/protocol/engineEvent";
import { endpointUrls } from "@/shared/lib/endpoints";
import {
  activeWalletMissing,
  type MoneroLockConfirmations,
} from "./browserSettingsSlice";
import { engineDeathReceived } from "./engineSlice";
import type { WidgetState } from "./widgetSlice";

export type SpendableBitcoin = Pick<
  BitcoinWalletStatus,
  "max_giveable_sats" | "max_giveable_fee_sats"
>;

export interface WalletState {
  wallet: WalletReady | null;
  bitcoin: BitcoinWalletStatus | null;
  lastKnownBalance: { address: string; sats: number } | null;
  walletSetup: WalletSetupRequest | null;
  walletSetupWait: "preparing" | "generating" | "opening" | null;
  walletSetupError: string | null;
  storeLost: boolean;
  walletOperations: Partial<
    Record<WalletOperationKind, WalletOperationOutcome>
  >;
  activeWalletOperation: WalletOperationKind | null;
}

const initialState: WalletState = {
  wallet: null,
  bitcoin: null,
  lastKnownBalance: null,
  walletSetup: null,
  walletSetupWait: null,
  walletSetupError: null,
  storeLost: false,
  walletOperations: {},
  activeWalletOperation: null,
};

export const PERSISTED_WALLET_FIELDS = [
  "lastKnownBalance",
] as const satisfies readonly (keyof WalletState)[];

export function setupWalletCommand(
  esploraUrl: string,
  syncServers: string,
  network: BitcoinNetwork,
  moneroLockConfirmations: MoneroLockConfirmations,
  onChainBackup: boolean,
  rememberedWallet: string | null,
): Command {
  return {
    cmd: "setup_wallet",
    args: {
      esplora_urls: endpointUrls(esploraUrl),
      sync_servers: endpointUrls(syncServers),
      network,
      monero_double_spend_safe_confirmations: moneroLockConfirmations,
      enable_apollo: onChainBackup,
      ...(rememberedWallet === null
        ? {}
        : { remembered_wallet: rememberedWallet }),
    },
  };
}

export const walletSlice = createSlice({
  name: "wallet",
  initialState,
  reducers: {
    walletReady(slice, action: PayloadAction<WalletReady>) {
      slice.wallet = action.payload;
      slice.bitcoin = null;
      slice.walletSetup = null;
      slice.walletSetupWait = null;
      slice.walletSetupError = null;
      slice.walletOperations = {};
    },
    walletStoreLost(slice) {
      slice.storeLost = true;
    },
    walletSetupFailed(slice, action: PayloadAction<string>) {
      slice.walletSetupWait = null;
      slice.walletSetupError = action.payload;
    },
    walletSetupAnswerResent(slice) {
      slice.walletSetupError = null;
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(activeWalletMissing, (slice, action) => {
        slice.walletSetupError = action.payload;
      })
      .addCase(engineDeathReceived, (slice) => {
        slice.walletSetup = null;
        slice.walletSetupWait = null;
        slice.activeWalletOperation = null;
      })
      .addMatcher(onEngine("WalletSetup"), (slice, action) => {
        const request = action.payload.event;

        if (!request.answered) {
          slice.walletSetup = request;
          slice.walletSetupWait = null;
          slice.walletSetupError = null;
          return;
        }

        if (slice.walletSetup?.request_id !== request.request_id) return;
        slice.walletSetup = null;
        switch (request.step.type) {
          case "Introduction":
          case "ChooseSeed":
            slice.walletSetupWait = "preparing";
            break;
          case "SeedDetails":
            slice.walletSetupWait =
              request.step.content.route === WalletSetupRoute.New
                ? "generating"
                : "opening";
            break;
          case "BackupSeed":
            slice.walletSetupWait = "opening";
            break;
        }
      })
      .addMatcher(onEngine("BitcoinWalletStatus"), (slice, action) => {
        const status = action.payload.event;
        slice.bitcoin = status;
        if (slice.wallet != null) {
          slice.lastKnownBalance = {
            address: slice.wallet.address,
            sats: status.confirmed_sats + status.pending_sats,
          };
        }
      })
      .addMatcher(onEngine("WalletOperationStarted"), (slice, action) => {
        const { operation } = action.payload.event;
        slice.activeWalletOperation = operation;
        delete slice.walletOperations[operation];
        if (
          operation === WalletOperationKind.Setup &&
          slice.wallet === null &&
          slice.walletSetupError !== null
        ) {
          slice.walletSetupError = null;
          slice.walletSetupWait = "preparing";
        }
        if (operation === WalletOperationKind.Sync) {
          delete slice.walletOperations[WalletOperationKind.Setup];
        }
      })
      .addMatcher(onEngine("WalletOperationFinished"), (slice, action) => {
        const { operation, outcome } = action.payload.event;
        if (slice.activeWalletOperation === operation) {
          slice.activeWalletOperation = null;
        }
        slice.walletOperations[operation] = outcome;
        if (
          operation === WalletOperationKind.Sync &&
          outcome.type === "Completed"
        ) {
          slice.walletSetupError = null;
          return;
        }
        if (operation !== WalletOperationKind.Setup) {
          return;
        }

        slice.walletSetup = null;
        slice.walletSetupWait = null;
        if (outcome.type === "Failed") {
          if (slice.wallet != null) {
            slice.walletSetupError = null;
            return;
          }
          slice.walletSetupError = outcome.content.error;
          return;
        }
        slice.walletSetupError = null;
      }),
  selectors: {
    selectWallet: (slice) => slice.wallet,
    selectBitcoinStatus: (slice) => slice.bitcoin,
    selectLastKnownBalance: (slice) => slice.lastKnownBalance,
    selectWalletSetup: (slice) => slice.walletSetup,
    selectWalletSetupWait: (slice) => slice.walletSetupWait,
    selectWalletSetupInProgress: (slice) => slice.walletSetupWait !== null,
    selectWalletScreensEnabled: (slice) =>
      slice.wallet !== null &&
      slice.walletSetup === null &&
      slice.walletSetupWait === null,
    selectWalletStoreLost: (slice) => slice.storeLost,
    selectWalletSetupError: (slice) => slice.walletSetupError,
    selectWalletSetupShown: (slice) =>
      slice.walletSetup !== null ||
      slice.walletSetupWait !== null ||
      (slice.wallet === null && slice.walletSetupError !== null),
    selectWalletOperations: (slice) => slice.walletOperations,
    selectActiveWalletOperation: (slice) => slice.activeWalletOperation,
  },
});

export const {
  walletReady,
  walletSetupAnswerResent,
  walletSetupFailed,
  walletStoreLost,
} = walletSlice.actions;

export function automaticSetupAnswer(
  request: WalletSetupRequest,
): WalletSetupResponse | null {
  if (request.step.type === "Introduction") return { type: "Continue" };
  if (
    request.step.type === "SeedDetails" &&
    request.step.content.route === WalletSetupRoute.New
  )
    return { type: "Choice", content: { type: "NewSeed" } };
  return null;
}

export const {
  selectWallet,
  selectBitcoinStatus,
  selectLastKnownBalance,
  selectWalletSetup,
  selectWalletSetupWait,
  selectWalletSetupInProgress,
  selectWalletScreensEnabled,
  selectWalletSetupError,
  selectWalletStoreLost,
  selectWalletSetupShown,
  selectWalletOperations,
  selectActiveWalletOperation,
} = walletSlice.selectors;

interface OpenWalletSource {
  wallet: WalletState;
  widget: WidgetState;
}

export function selectOpenWalletId({
  wallet,
  widget,
}: OpenWalletSource): string | null {
  if (isWidget) return widget.wallet;
  return wallet.wallet === null ? null : wallet.wallet.fingerprint;
}

export function selectWalletOpen(state: OpenWalletSource): boolean {
  return selectOpenWalletId(state) !== null;
}

export function selectSpendableBitcoin({
  wallet,
  widget,
}: OpenWalletSource): SpendableBitcoin | null {
  return isWidget ? widget.bitcoin : wallet.bitcoin;
}
