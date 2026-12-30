import { createSelector, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { BitcoinNetwork, type Command } from "gui-shared/models";
import { settingsReducer, setTheme, Theme } from "gui-shared/store";
import defaultMoneroNodes from "../../../default-monero-nodes.json";
import defaultEsploraUrls from "../../../default-esplora-urls.json";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { endpointUrls } from "@/shared/lib/endpoints";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { walletReady } from "./walletSlice";
import { engineDeathReceived } from "./engineSlice";

const initialSharedSettings = {
  ...settingsReducer(undefined, { type: "" }),
  theme: Theme.Light,
};
export const sharedSettingsReducer: typeof settingsReducer = (
  state = initialSharedSettings,
  action,
) => settingsReducer(state, action);

export interface NetworkEndpoints {
  esploraUrl: string;
  moneroAddress: string;
  bitcoinRefundAddress?: string;
}

export const MONERO_LOCK_CONFIRMATION_CHOICES = [3, 5, 7, 10] as const;

export type MoneroLockConfirmations =
  (typeof MONERO_LOCK_CONFIRMATION_CHOICES)[number];

export type ResettableSetting =
  | "esploraUrl"
  | "moneroNode"
  | "syncServers"
  | "moneroLockConfirmations"
  | "onChainBackup";

export type RestartSetting = Extract<
  ResettableSetting,
  "esploraUrl" | "syncServers" | "moneroLockConfirmations" | "onChainBackup"
>;

type RestartValues = { [Setting in RestartSetting]: string | number | boolean };

type SetupWalletArgs = Extract<Command, { cmd: "setup_wallet" }>["args"];

export interface BrowserSettingsState {
  endpoints: Record<BitcoinNetwork, NetworkEndpoints>;
  moneroNodes: Record<BitcoinNetwork, string>;
  syncServers: Record<BitcoinNetwork, string>;
  moneroLockConfirmations: MoneroLockConfirmations;
  onChainBackup: boolean;
  preferredSwapSite: string | null;
  themeFollowsSystem: boolean;
  activeWallet: string | null;
  closingWallet: boolean;
  moneroNodeSuggestions: Record<BitcoinNetwork, string[]>;
  setupSent: RestartValues | null;
  engineSetup: RestartValues | null;
}

const initialState: BrowserSettingsState = {
  endpoints: {
    [BitcoinNetwork.Mainnet]: {
      esploraUrl: defaultEsploraUrls.mainnet.join("\n"),
      moneroAddress: "",
    },
    [BitcoinNetwork.Testnet]: {
      esploraUrl: defaultEsploraUrls.testnet.join("\n"),
      moneroAddress:
        "56cVMbRA3y2bKQ8YsKetfxe1Jz4KK5oARc3djhuujd8LXXZ4obbokjaDxEMKH7DpApMb1Zu4NMBPA3iy7Wa1JpwMD6BKsFq",
    },
  },
  moneroNodes: {
    [BitcoinNetwork.Mainnet]: defaultMoneroNodes.mainnet.join("\n"),
    [BitcoinNetwork.Testnet]: defaultMoneroNodes.stagenet.join("\n"),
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
  themeFollowsSystem: false,
  activeWallet: null,
  closingWallet: false,
  moneroNodeSuggestions: {
    [BitcoinNetwork.Mainnet]: [],
    [BitcoinNetwork.Testnet]: [],
  },
  setupSent: null,
  engineSetup: null,
};

function settingValue(
  slice: BrowserSettingsState,
  setting: ResettableSetting,
): string | number | boolean {
  switch (setting) {
    case "esploraUrl":
      return endpointUrls(slice.endpoints[BUILD_NETWORK].esploraUrl).join("\n");
    case "moneroNode":
      return endpointUrls(slice.moneroNodes[BUILD_NETWORK]).join("\n");
    case "syncServers":
      return endpointUrls(slice.syncServers[BUILD_NETWORK]).join("\n");
    case "moneroLockConfirmations":
    case "onChainBackup":
      return slice[setting];
  }
}

const RESTART_SETTINGS: readonly RestartSetting[] = [
  "esploraUrl",
  "syncServers",
  "moneroLockConfirmations",
  "onChainBackup",
];

export const PERSISTED_SETTINGS_FIELDS = [
  "endpoints",
  "moneroNodes",
  "syncServers",
  "moneroLockConfirmations",
  "onChainBackup",
  "preferredSwapSite",
  "themeFollowsSystem",
  "activeWallet",
] as const satisfies readonly (keyof BrowserSettingsState)[];

const networkEndpoints = createSelector(
  [
    (slice: BrowserSettingsState) => slice.endpoints[BUILD_NETWORK],
    (slice: BrowserSettingsState) => slice.moneroNodes[BUILD_NETWORK],
  ],
  (endpoints, moneroNode) => ({
    ...endpoints,
    moneroNode,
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
    setThemeFollowsSystem(slice, action: PayloadAction<boolean>) {
      slice.themeFollowsSystem = action.payload;
    },
    settingReset(slice, action: PayloadAction<ResettableSetting>) {
      const setting = action.payload;
      switch (setting) {
        case "esploraUrl":
          slice.endpoints[BUILD_NETWORK].esploraUrl =
            initialState.endpoints[BUILD_NETWORK].esploraUrl;
          return;
        case "moneroNode":
          slice.moneroNodes[BUILD_NETWORK] =
            initialState.moneroNodes[BUILD_NETWORK];
          return;
        case "syncServers":
          slice.syncServers[BUILD_NETWORK] =
            initialState.syncServers[BUILD_NETWORK];
          return;
        case "moneroLockConfirmations":
          slice.moneroLockConfirmations = initialState.moneroLockConfirmations;
          return;
        case "onChainBackup":
          slice.onChainBackup = initialState.onChainBackup;
          return;
      }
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
      slice.moneroNodes[BUILD_NETWORK] = action.payload;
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
    moneroNodeSuggestionsLoaded(
      slice,
      action: PayloadAction<typeof defaultMoneroNodes>,
    ) {
      slice.moneroNodeSuggestions = {
        [BitcoinNetwork.Mainnet]: action.payload.mainnet,
        [BitcoinNetwork.Testnet]: action.payload.stagenet,
      };
      if (slice.moneroNodes[BUILD_NETWORK] !== "") {
        return;
      }

      const [firstSuggestion] = slice.moneroNodeSuggestions[BUILD_NETWORK];
      if (firstSuggestion != null) {
        slice.moneroNodes[BUILD_NETWORK] = firstSuggestion;
      }
    },
    walletSetupSent(slice, action: PayloadAction<SetupWalletArgs>) {
      const args = action.payload;
      slice.closingWallet = false;
      slice.setupSent = {
        esploraUrl: args.esplora_urls.join("\n"),
        syncServers: args.sync_servers.join("\n"),
        moneroLockConfirmations: args.monero_double_spend_safe_confirmations,
        onChainBackup: args.enable_apollo === true,
      };
    },
    activeWalletCleared(slice) {
      slice.activeWallet = null;
      slice.closingWallet = true;
    },
    activeWalletKept(slice, action: PayloadAction<string | null>) {
      slice.activeWallet = action.payload;
      slice.closingWallet = false;
    },
    activeWalletMissing(slice, _action: PayloadAction<string>) {
      slice.activeWallet = null;
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(setTheme, (slice) => {
        slice.themeFollowsSystem = false;
      })
      .addCase(walletReady, (slice, action) => {
        if (!slice.closingWallet)
          slice.activeWallet = action.payload.fingerprint;
        slice.engineSetup = slice.setupSent;
      })
      .addCase(engineDeathReceived, (slice) => {
        slice.setupSent = null;
        slice.engineSetup = null;
      }),
  selectors: {
    selectEndpoints: networkEndpoints,
    selectMoneroNodes: (slice) =>
      slice.moneroNodes[BUILD_NETWORK]
        .split(/\r?\n/)
        .map((url) => url.trim())
        .filter(Boolean),
    selectSyncServers: (slice) => slice.syncServers[BUILD_NETWORK],
    selectMoneroLockConfirmations: (slice) => slice.moneroLockConfirmations,
    selectOnChainBackup: (slice) => slice.onChainBackup,
    selectPreferredSwapSite: (slice) => slice.preferredSwapSite,
    selectThemeFollowsSystem: (slice) => slice.themeFollowsSystem,
    selectActiveWallet: (slice) => slice.activeWallet,
    selectMoneroNodeSuggestions: (slice) =>
      slice.moneroNodeSuggestions[BUILD_NETWORK],
    selectSettingIsDefault: (slice, setting: ResettableSetting) =>
      settingValue(slice, setting) === settingValue(initialState, setting),
    selectSettingsAwaitingRestart: createSelector(
      [
        (slice: BrowserSettingsState) => slice.engineSetup,
        (slice: BrowserSettingsState) => settingValue(slice, "esploraUrl"),
        (slice: BrowserSettingsState) => settingValue(slice, "syncServers"),
        (slice: BrowserSettingsState) => slice.moneroLockConfirmations,
        (slice: BrowserSettingsState) => slice.onChainBackup,
      ],
      (
        engineSetup,
        esploraUrl,
        syncServers,
        moneroLockConfirmations,
        onChainBackup,
      ) => {
        if (engineSetup === null) return [];
        const current = {
          esploraUrl,
          syncServers,
          moneroLockConfirmations,
          onChainBackup,
        };
        return RESTART_SETTINGS.filter(
          (setting) => current[setting] !== engineSetup[setting],
        );
      },
    ),
  },
});

export const {
  setPreferredSwapSite,
  setThemeFollowsSystem,
  settingReset,
  setEsploraUrl,
  setSyncServers,
  setMoneroLockConfirmations,
  setOnChainBackup,
  setMoneroNode,
  setMoneroAddress,
  setBitcoinRefundAddress,
  moneroNodeSuggestionsLoaded,
  walletSetupSent,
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
  selectThemeFollowsSystem,
  selectActiveWallet,
  selectMoneroNodeSuggestions,
  selectSettingIsDefault,
  selectSettingsAwaitingRestart,
} = browserSettingsSlice.selectors;
