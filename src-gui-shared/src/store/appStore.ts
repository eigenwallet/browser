import type { Store } from "@reduxjs/toolkit";
import type { AppStore } from "./createStore";

let current: Store | null = null;

export function registerAppStore(store: Store): void {
  current = store;
}

export function appStore(): AppStore {
  if (current === null) {
    throw new Error(
      "The app store was used before the app registered it. The app's entry point has to create the store before anything else runs.",
    );
  }

  return current as AppStore;
}
