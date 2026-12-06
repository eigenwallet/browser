import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";

export type WebsiteSite = { origin: string; privateWindow: boolean };

export type WebsiteMaker = { label: string; peerId: string };

export type ConnectedWebsite = {
  origin: string;
  privateWindow: boolean;
  makers: WebsiteMaker[];
};

export interface WebsitesState {
  start: WebsiteStartRequest | null;
  connected: ConnectedWebsite[];
  setupSite: WebsiteSite | null;
}

const initialState: WebsitesState = {
  start: null,
  connected: [],
  setupSite: null,
};

export const websitesSlice = createSlice({
  name: "websites",
  initialState,
  reducers: {
    websiteStartChanged(
      slice,
      action: PayloadAction<WebsiteStartRequest | null>,
    ) {
      slice.start = action.payload;
    },

    connectedWebsitesChanged(slice, action: PayloadAction<ConnectedWebsite[]>) {
      slice.connected = action.payload;
    },
  },
  selectors: {
    selectWebsiteStart: (slice) => slice.start,
    selectConnectedWebsites: (slice) => slice.connected,
    selectSetupSite: (slice) => slice.setupSite,
    selectSetupRowSite: (slice): WebsiteSite | null =>
      slice.start ?? slice.setupSite,
  },
});

export const { websiteStartChanged, connectedWebsitesChanged } =
  websitesSlice.actions;

export const {
  selectWebsiteStart,
  selectConnectedWebsites,
  selectSetupSite,
  selectSetupRowSite,
} = websitesSlice.selectors;

export const selectConnectedOrigins = createSelector(
  [selectConnectedWebsites],
  (sites): string[] => [...new Set(sites.map((site) => site.origin))].sort(),
);

export function connectedWebsites(
  widgets: Iterable<{
    origin: string;
    privateWindow: boolean;
    maker: WebsiteMaker;
  }>,
): ConnectedWebsite[] {
  const sites = new Map<string, ConnectedWebsite>();
  for (const { origin, privateWindow, maker } of widgets) {
    const key = `${privateWindow}:${origin}`;
    const site = sites.get(key) ?? { origin, privateWindow, makers: [] };
    sites.set(key, site);
    if (!site.makers.some((known) => known.peerId === maker.peerId))
      site.makers.push({ label: maker.label, peerId: maker.peerId });
  }
  return [...sites.values()];
}
