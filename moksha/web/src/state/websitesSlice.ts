import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type {
  WebsiteControlRequest,
  WebsiteStartRequest,
} from "@/protocol/websiteRequests";

export type ConnectedWebsite = { origin: string; privateWindow: boolean };

export interface WebsitesState {
  review: WebsiteControlRequest | null;
  start: WebsiteStartRequest | null;
  connected: ConnectedWebsite[];
  requests: number;
}

const initialState: WebsitesState = {
  review: null,
  start: null,
  connected: [],
  requests: 0,
};

export const websitesSlice = createSlice({
  name: "websites",
  initialState,
  reducers: {
    websiteReviewChanged(
      slice,
      action: PayloadAction<WebsiteControlRequest | null>,
    ) {
      slice.review = action.payload;
    },
    websiteStartChanged(
      slice,
      action: PayloadAction<WebsiteStartRequest | null>,
    ) {
      slice.start = action.payload;
    },
    connectedWebsitesChanged(slice, action: PayloadAction<ConnectedWebsite[]>) {
      slice.connected = action.payload;
    },
    websiteRequestReceived(slice) {
      slice.requests += 1;
    },
  },
  selectors: {
    selectWebsiteReview: (slice) => slice.review,
    selectWebsiteStart: (slice) => slice.start,
    selectConnectedWebsites: (slice) => slice.connected,
    selectWebsiteRequestCount: (slice) => slice.requests,
  },
});

export const {
  websiteReviewChanged,
  websiteStartChanged,
  connectedWebsitesChanged,
  websiteRequestReceived,
} = websitesSlice.actions;

export const {
  selectWebsiteReview,
  selectWebsiteStart,
  selectConnectedWebsites,
  selectWebsiteRequestCount,
} = websitesSlice.selectors;

export const selectConnectedOrigins = createSelector(
  [selectConnectedWebsites],
  (sites): string[] => [...new Set(sites.map((site) => site.origin))].sort(),
);
