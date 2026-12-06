import { createSlice } from "@reduxjs/toolkit";
import type { WidgetBitcoinStatus } from "./widgetSnapshot";

export interface WidgetState {
  wallet: string | null;
  bitcoin: WidgetBitcoinStatus | null;
}

const initialState: WidgetState = { wallet: null, bitcoin: null };

export const widgetSlice = createSlice({
  name: "widget",
  initialState,
  reducers: {},
  selectors: {
    selectWidgetWallet: (slice) => slice.wallet,
    selectWidgetBitcoin: (slice) => slice.bitcoin,
  },
});

export const { selectWidgetWallet, selectWidgetBitcoin } =
  widgetSlice.selectors;
