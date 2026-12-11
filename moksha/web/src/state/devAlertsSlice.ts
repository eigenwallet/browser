import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";

export const DEV_ALERT_SEVERITIES = ["info", "warning", "error"] as const;

export type DevAlertSeverity = (typeof DEV_ALERT_SEVERITIES)[number];

export interface DevAlert {
  id: number;
  severity: DevAlertSeverity;
  title: string;
  body: string;
  advise_against_starting_swaps: boolean;
  show_in_popup: boolean;
}

export interface DevAlertsState {
  alerts: DevAlert[];
  closed: string[];
}

export const PERSISTED_DEV_ALERTS_FIELDS = [
  "closed",
] as const satisfies readonly (keyof DevAlertsState)[];

const initialState: DevAlertsState = {
  alerts: [],
  closed: [],
};

export function devAlertKey(alert: DevAlert): string {
  return `${alert.id}\n${alert.title}`;
}

export const devAlertsSlice = createSlice({
  name: "devAlerts",
  initialState,
  reducers: {
    devAlertsLoaded(slice, action: PayloadAction<DevAlert[]>) {
      slice.alerts = action.payload;
      const keys = action.payload.map(devAlertKey);
      slice.closed = slice.closed.filter((key) => keys.includes(key));
    },
    devAlertClosed(slice, action: PayloadAction<string>) {
      if (!slice.closed.includes(action.payload))
        slice.closed.push(action.payload);
    },
  },
  selectors: {
    selectOpenDevAlerts: createSelector(
      [
        (slice: DevAlertsState) => slice.alerts,
        (slice: DevAlertsState) => slice.closed,
      ],
      (alerts, closed) =>
        alerts.filter((alert) => !closed.includes(devAlertKey(alert))),
    ),
    selectAdviseAgainstStartingSwaps: (slice) =>
      slice.alerts.some((alert) => alert.advise_against_starting_swaps),
  },
});

export const { devAlertsLoaded, devAlertClosed } = devAlertsSlice.actions;

export const { selectOpenDevAlerts, selectAdviseAgainstStartingSwaps } =
  devAlertsSlice.selectors;
