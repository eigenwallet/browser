// @vitest-environment jsdom
import { expect, it } from "vitest";
import { store } from "./store";
import { extensionSnapshot, extensionSnapshotReceived } from "./extensionProtocol";
import {
  connectedWebsitesChanged,
  websiteRequestReceived,
  websiteReviewChanged,
  websiteStartChanged,
} from "./websitesSlice";
import {
  engineCrashesChanged,
  extensionConnectionChanged,
  extensionReviewAnswered,
  extensionReviewSent,
  recoveryModeStarted,
} from "./engineSlice";

it("gives a website the engine resources and the sync without the backups", () => {
  const snapshot = extensionSnapshot(store.getState());
  snapshot.walletSync.syncSummary = { type: "NotConfigured" };
  snapshot.engineResources.memory = [{ at: 1, bytes: 4096 }];
  store.dispatch(extensionSnapshotReceived(snapshot));
  const state = store.getState();
  expect(state.walletSync.syncSummary).toEqual({ type: "NotConfigured" });
  expect(state.engineResources.memory).toEqual([{ at: 1, bytes: 4096 }]);
  expect(snapshot.walletSync).not.toHaveProperty("apolloStatus");
});

it("gives a website exactly these fields", () => {
  const snapshot = extensionSnapshot(store.getState());
  const fields = Object.fromEntries(
    Object.entries(snapshot)
      .filter(([key]) => key !== "approvals")
      .map(([key, value]) => [key, Object.keys(value).sort()]),
  );
  expect(Object.keys(snapshot).sort()).toEqual([
    "approvals",
    "captcha",
    "engine",
    "engineQueries",
    "engineResources",
    "history",
    "maker",
    "swaps",
    "wallet",
    "walletSync",
  ]);
  expect(fields).toEqual({
    engine: ["lifecycle", "network"],
    captcha: ["captchaChallenges", "captchaError", "captchaRequest"],
    maker: ["nextRedialAttemptAtMs", "quotes"],
    history: ["pastSwaps", "pastSwapsNextOffset", "resumableSwaps"],
    wallet: [
      "activeWalletOperation",
      "bitcoin",
      "wallet",
      "walletOperations",
    ],
    swaps: [
      "approvedAmounts",
      "approvedDetails",
      "drivers",
      "progress",
      "startFlows",
    ],
    engineQueries: [
      "autoResume",
      "memoryUsage",
      "moneroScannerWorkload",
      "pastSwaps",
      "resumableSwaps",
      "swapDrivers",
      "syncSummary",
    ],
    engineResources: ["memory", "moneroScannerWorkload"],
    walletSync: ["syncSummary"],
  });
});

it("gives a website nothing of the websites or the engine besides its lifecycle", () => {
  const before = extensionSnapshot(store.getState());
  store.dispatch(
    websiteReviewChanged({
      id: "review",
      origin: "https://other.test",
      command: {
        cmd: "resume_swap",
        args: { swap_id: "swap", monero_nodes: [] },
      },
    }),
  );
  store.dispatch(
    websiteStartChanged({
      id: "start",
      origin: "https://other.test",
      lockSats: 1_000,
      step: "deposit",
    }),
  );
  store.dispatch(
    connectedWebsitesChanged([
      { origin: "https://other.test", privateWindow: true },
    ]),
  );
  store.dispatch(websiteRequestReceived());
  store.dispatch(extensionReviewSent());
  const engine = store.getState().engine;
  store.dispatch(extensionConnectionChanged({ state: "error", detail: "x" }));
  store.dispatch(recoveryModeStarted());
  store.dispatch(
    engineCrashesChanged({
      reports: [],
      historyError: "/home/user/secret",
      saveError: "/home/user/secret",
      unsavedReports: [],
    }),
  );
  try {
    expect(extensionSnapshot(store.getState())).toEqual(before);
  } finally {
    store.dispatch(websiteReviewChanged(null));
    store.dispatch(websiteStartChanged(null));
    store.dispatch(connectedWebsitesChanged([]));
    store.dispatch(extensionReviewAnswered());
    store.dispatch(extensionConnectionChanged(engine.extensionConnection));
    store.dispatch(engineCrashesChanged(engine.crashes));
  }
});
