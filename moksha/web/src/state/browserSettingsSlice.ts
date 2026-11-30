import { createSelector, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { BitcoinNetwork } from "gui-shared/models";
import defaultMoneroNodes from "../../../default-monero-nodes.json";
import defaultEsploraUrls from "../../../default-esplora-urls.json";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { walletReady } from "./walletSlice";
import {
  SWAP_TUTORIAL_POSTPONE_MS,
  type SwapTutorialRecord,
} from "./swapTutorial";

export interface NetworkEndpoints {
  esploraUrl: string;
  moneroNode: string;
  moneroAddress: string;
  bitcoinRefundAddress?: string;
}

export const MONERO_LOCK_CONFIRMATION_CHOICES = [3, 5, 7, 10] as const;

export type MoneroLockConfirmations =
  (typeof MONERO_LOCK_CONFIRMATION_CHOICES)[number];

export interface BrowserSettingsState {
  endpoints: Record<BitcoinNetwork, NetworkEndpoints>;
  syncServers: Record<BitcoinNetwork, string>;
  moneroLockConfirmations: MoneroLockConfirmations;
  onChainBackup: boolean;
  preferredSwapSite: string | null;
  swapTutorial: SwapTutorialRecord;
  activeWallet: string | null;
  moneroNodeSuggestions: Record<BitcoinNetwork, string[]>;
}

const initialState: BrowserSettingsState = {
  endpoints: {
    [BitcoinNetwork.Mainnet]: {
      esploraUrl: defaultEsploraUrls.mainnet.join("\n"),
      moneroNode: defaultMoneroNodes.mainnet.join("\n"),
      moneroAddress: "",
    },
    [BitcoinNetwork.Testnet]: {
      esploraUrl: defaultEsploraUrls.testnet.join("\n"),
      moneroNode: defaultMoneroNodes.stagenet.join("\n"),
      moneroAddress:
        "56cVMbRA3y2bKQ8YsKetfxe1Jz4KK5oARc3djhuujd8LXXZ4obbokjaDxEMKH7DpApMb1Zu4NMBPA3iy7Wa1JpwMD6BKsFq",
    },
  },
  syncServers: {
    [BitcoinNetwork.Mainnet]:
      import.meta.env.VITE_MAINNET_SYNC_SERVER_URLS?.trim() ?? "",
    [BitcoinNetwork.Testnet]:
      import.meta.env.VITE_TESTNET_SYNC_SERVER_URLS?.trim() ?? "",
  },
  moneroLockConfirmations: 5,
  onChainBackup: true,
  preferredSwapSite: null,
  swapTutorial: { status: "pending" },
  activeWallet: null,
  moneroNodeSuggestions: {
    [BitcoinNetwork.Mainnet]: [],
    [BitcoinNetwork.Testnet]: [],
  },
};

export const PERSISTED_SETTINGS_FIELDS = [
  "endpoints",
  "syncServers",
  "swapTutorial",
  "moneroLockConfirmations",
  "onChainBackup",
  "preferredSwapSite",
  "activeWallet",
] as const satisfies readonly (keyof BrowserSettingsState)[];

const networkEndpoints = createSelector(
  [(slice: BrowserSettingsState) => slice.endpoints[BUILD_NETWORK]],
  (endpoints) => ({
    ...endpoints,
    maker: deploymentMaker(BUILD_NETWORK).address,
  }),
);

export const browserSettingsSlice = createSlice({
  name: "browserSettings",
  initialState,
  reducers: {
    setPreferredSwapSite(slice, action: PayloadAction<string>) {
      slice.preferredSwapSite = action.payload;
    },
    resetSettings(slice) {
      const defaults = initialState.endpoints[BUILD_NETWORK];
      const endpoints = slice.endpoints[BUILD_NETWORK];
      endpoints.esploraUrl = defaults.esploraUrl;
      endpoints.moneroNode = defaults.moneroNode;
      slice.syncServers[BUILD_NETWORK] = initialState.syncServers[BUILD_NETWORK];
      slice.moneroLockConfirmations = initialState.moneroLockConfirmations;
      slice.onChainBackup = initialState.onChainBackup;
    },
    setEsploraUrl(slice, action: PayloadAction<string>) {
      slice.endpoints[BUILD_NETWORK].esploraUrl = action.payload;
    },
    setSyncServers(slice, action: PayloadAction<string>) {
      slice.syncServers[BUILD_NETWORK] = action.payload;
    },
    setMoneroLockConfirmations(
      slice,
      action: PayloadAction<MoneroLockConfirmations>,
    ) {
      slice.moneroLockConfirmations = action.payload;
    },
    setMoneroNode(slice, action: PayloadAction<string>) {
      slice.endpoints[BUILD_NETWORK].moneroNode = action.payload;
    },
    setOnChainBackup(slice, action: PayloadAction<boolean>) {
      slice.onChainBackup = action.payload;
    },
    setMoneroAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[BUILD_NETWORK].moneroAddress = action.payload.replace(
        /\s/g,
        "",
      );
    },
    setBitcoinRefundAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[BUILD_NETWORK].bitcoinRefundAddress =
        action.payload.replace(/\s/g, "");
    },
    swapTutorialPostponed(slice, action: PayloadAction<{ nowMs: number }>) {
      slice.swapTutorial = {
        status: "postponed",
        showAfterMs: action.payload.nowMs + SWAP_TUTORIAL_POSTPONE_MS,
      };
    },
    swapTutorialFinished(slice) {
      slice.swapTutorial = { status: "finished" };
    },
    moneroNodeSuggestionsLoaded(
      slice,
      action: PayloadAction<typeof defaultMoneroNodes>,
    ) {
      const endpoints = slice.endpoints[BUILD_NETWORK];
      slice.moneroNodeSuggestions = {
        [BitcoinNetwork.Mainnet]: action.payload.mainnet,
        [BitcoinNetwork.Testnet]: action.payload.stagenet,
      };
      if (endpoints.moneroNode !== "") {
        return;
      }

      const [firstSuggestion] = slice.moneroNodeSuggestions[BUILD_NETWORK];
      if (firstSuggestion != null) {
        endpoints.moneroNode = firstSuggestion;
      }
    },
    activeWalletCleared(slice) {
      slice.activeWallet = null;
    },
    activeWalletKept(slice, action: PayloadAction<string>) {
      slice.activeWallet = action.payload;
    },
    activeWalletMissing(slice, _action: PayloadAction<string>) {
      slice.activeWallet = null;
    },
  },
  extraReducers: (builder) =>
    builder.addCase(walletReady, (slice, action) => {
      slice.activeWallet = action.payload.fingerprint;
    }),
  selectors: {
    selectEndpoints: networkEndpoints,
    selectMoneroNodes: (slice) =>
      networkEndpoints(slice)
        .moneroNode.split(/\r?\n/)
        .map((url) => url.trim())
        .filter(Boolean),
    selectSyncServers: (slice) => slice.syncServers[BUILD_NETWORK],
    selectMoneroLockConfirmations: (slice) => slice.moneroLockConfirmations,
    selectOnChainBackup: (slice) => slice.onChainBackup,
    selectPreferredSwapSite: (slice) => slice.preferredSwapSite,
    selectSwapTutorial: (slice) => slice.swapTutorial,
    selectActiveWallet: (slice) => slice.activeWallet,
    selectMoneroNodeSuggestions: (slice) =>
      slice.moneroNodeSuggestions[BUILD_NETWORK],
  },
});

export const {
  setPreferredSwapSite,
  resetSettings,
  setEsploraUrl,
  setSyncServers,
  setMoneroLockConfirmations,
  setOnChainBackup,
  setMoneroNode,
  setMoneroAddress,
  setBitcoinRefundAddress,
  swapTutorialPostponed,
  swapTutorialFinished,
  moneroNodeSuggestionsLoaded,
  activeWalletCleared,
  activeWalletKept,
  activeWalletMissing,
} = browserSettingsSlice.actions;

export const {
  selectEndpoints,
  selectMoneroNodes,
  selectSyncServers,
  selectMoneroLockConfirmations,
  selectOnChainBackup,
  selectPreferredSwapSite,
  selectSwapTutorial,
  selectActiveWallet,
  selectMoneroNodeSuggestions,
} = browserSettingsSlice.selectors;
