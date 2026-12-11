import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export interface NewestRelease {
  version: string;
  newer: boolean;
}

export interface ReleaseState {
  newest: NewestRelease | null;
  readError: string | null;
  closed: string | null;
}

export const PERSISTED_RELEASE_FIELDS = [
  "closed",
] as const satisfies readonly (keyof ReleaseState)[];

const initialState: ReleaseState = {
  newest: null,
  readError: null,
  closed: null,
};

export const releaseSlice = createSlice({
  name: "release",
  initialState,
  reducers: {
    releaseRead(slice, action: PayloadAction<NewestRelease>) {
      slice.newest = action.payload;
      slice.readError = null;
    },
    releaseReadFailed(slice, action: PayloadAction<string>) {
      slice.readError = action.payload;
    },
    releaseNoticeClosed(slice, action: PayloadAction<string>) {
      slice.closed = action.payload;
    },
  },
  selectors: {
    selectOpenRelease: (slice) =>
      slice.newest !== null &&
      slice.newest.newer &&
      slice.newest.version !== slice.closed
        ? slice.newest.version
        : null,
    selectNewerRelease: (slice) =>
      slice.newest !== null && slice.newest.newer ? slice.newest.version : null,
    selectNewestRelease: (slice) => slice.newest,
    selectReleaseReadError: (slice) => slice.readError,
  },
});

export const { releaseRead, releaseReadFailed, releaseNoticeClosed } =
  releaseSlice.actions;

export const {
  selectOpenRelease,
  selectNewerRelease,
  selectNewestRelease,
  selectReleaseReadError,
} = releaseSlice.selectors;
