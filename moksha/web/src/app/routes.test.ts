import { describe, expect, it } from "vitest";
import { DIAGNOSTICS_SECTIONS } from "@/features/diagnostics/diagnosticsCommonViews";
import {
  routeFromHash,
  routeHash,
  SETTINGS_TABS,
  shownRoute,
  type Route,
} from "./routes";

describe("browser app navigation", () => {
  it.each<[string, Route]>([
    ["#history", { page: "history" }],
    ["#transactions", { page: "transactions" }],
    ["#wallet", { page: "wallet" }],
    ["#withdraw", { page: "withdraw" }],
    ["#recovery", { page: "recovery" }],
    ["#diagnostics", { page: "diagnostics", section: "Overview" }],
    ["#diagnostics/overview", { page: "diagnostics", section: "Overview" }],
    ["#diagnostics/storage", { page: "diagnostics", section: "Storage" }],
    ["#diagnostics/build", { page: "diagnostics", section: "Build" }],
    ["#diagnostics/unknown", { page: "swap" }],
    ["#settings", { page: "settings", tab: "appearance" }],
    ["#settings/appearance", { page: "settings", tab: "appearance" }],
    ["#settings/bitcoin", { page: "settings", tab: "bitcoin" }],
    ["#settings/monero", { page: "settings", tab: "monero" }],
    ["#settings/sync", { page: "settings", tab: "sync" }],
    ["#settings/swap", { page: "settings", tab: "swap" }],
    ["#settings/sites", { page: "settings", tab: "sites" }],
    ["#settings/wallet", { page: "settings", tab: "wallet" }],
    ["#settings/engine", { page: "settings", tab: "engine" }],
    ["#settings/unknown", { page: "swap" }],
    ["#settings/", { page: "swap" }],
    ["#Settings/bitcoin", { page: "swap" }],
    ["#diagnostics/Storage", { page: "swap" }],
    ["#unknown", { page: "swap" }],
    ["", { page: "swap" }],
  ])("maps %s to %o", (hash, route) => {
    expect(routeFromHash(hash)).toEqual(route);
  });

  it.each<Route>([
    { page: "swap" },
    { page: "history" },
    { page: "recovery" },
    ...DIAGNOSTICS_SECTIONS.map(
      (section): Route => ({ page: "diagnostics", section }),
    ),
    ...SETTINGS_TABS.map(({ tab }): Route => ({ page: "settings", tab })),
  ])("reads the hash of %o back as the same route", (route) => {
    expect(routeFromHash(routeHash(route))).toEqual(route);
  });

  it.each<[Route, boolean, Route]>([
    [{ page: "history" }, true, { page: "history" }],
    [{ page: "transactions" }, true, { page: "transactions" }],
    [{ page: "wallet" }, true, { page: "wallet" }],
    [{ page: "history" }, false, { page: "swap" }],
    [{ page: "transactions" }, false, { page: "swap" }],
    [{ page: "wallet" }, false, { page: "swap" }],
    [{ page: "recovery" }, true, { page: "recovery" }],
    [{ page: "recovery" }, false, { page: "swap" }],
    [
      { page: "settings", tab: "wallet" },
      false,
      { page: "settings", tab: "wallet" },
    ],
    [
      { page: "diagnostics", section: "Log" },
      false,
      { page: "diagnostics", section: "Log" },
    ],
  ])(
    "shows %o with wallet tabs %s as %o",
    (route, walletScreensEnabled, shown) => {
      expect(shownRoute(route, walletScreensEnabled, false)).toEqual(shown);
    },
  );

  it.each<[Route, Route]>([
    [{ page: "swap" }, { page: "wallet" }],
    [{ page: "history" }, { page: "wallet" }],
    [{ page: "transactions" }, { page: "wallet" }],
    [{ page: "wallet" }, { page: "wallet" }],
    [{ page: "withdraw" }, { page: "wallet" }],
    [{ page: "recovery" }, { page: "wallet" }],
    [
      { page: "settings", tab: "wallet" },
      { page: "settings", tab: "wallet" },
    ],
    [
      { page: "diagnostics", section: "Log" },
      { page: "diagnostics", section: "Log" },
    ],
  ])("shows %o as %o while the wallet setup shows", (route, shown) => {
    expect(shownRoute(route, false, true)).toEqual(shown);
  });
});
