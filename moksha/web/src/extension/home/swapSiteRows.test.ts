import { describe, expect, it } from "vitest";
import { ENGINE_STOPPED_TITLE } from "@/features/engine-status/engineStopped";
import type { SwapSite } from "@/extension/sites/useSwapSites";
import { SETUP_BLOCKS, swapSiteRows, type SwapSiteRow } from "./swapSiteRows";

const BUILT_IN = "https://unstoppableswap.net";
const kestrel = { label: "Kestrel", peerId: "12D3KooWKestrel" };
const harbor = { label: "Harbor", peerId: "12D3KooWHarbor" };

const site = (origin: string, extra: Partial<SwapSite> = {}): SwapSite => ({
  origin,
  enabled: true,
  privateWindow: false,
  standard: false,
  unreachedTabs: 0,
  ...extra,
});

const rows = (extra: Partial<Parameters<typeof swapSiteRows>[0]> = {}) =>
  swapSiteRows({
    sites: [
      site("https://a.test"),
      site(BUILT_IN, { standard: true }),
      site("https://b.test", { privateWindow: true }),
      site("https://off.test", { enabled: false }),
    ],
    connected: [],
    setup: null,
    engineRunning: true,
    defaultOrigin: BUILT_IN,
    privateContext: false,
    ...extra,
  });

it("lists the enabled sites, the default first, and leads with its Open site", () => {
  expect(
    rows().map(({ origin, state, action, primary, blocked }) => ({
      origin,
      state,
      action,
      primary,
      blocked,
    })),
  ).toEqual([
    { origin: BUILT_IN, state: "closed", action: "open", primary: true, blocked: null },
    { origin: "https://a.test", state: "closed", action: "open", primary: false, blocked: null },
    { origin: "https://b.test", state: "closed", action: "open", primary: false, blocked: null },
  ]);
});

it("names one maker, several makers, or none, and only for a connected site", () => {
  const [builtIn, a, b] = rows({
    connected: [
      { origin: BUILT_IN, privateWindow: false, makers: [kestrel] },
      { origin: "https://b.test", privateWindow: true, makers: [kestrel, harbor] },
      { origin: "https://a.test", privateWindow: true, makers: [harbor] },
    ],
  });
  expect(builtIn).toMatchObject({ state: "connected", maker: kestrel, action: "swap", primary: true });
  expect(b).toMatchObject({ state: "connected", maker: "several", privateWindow: true });
  expect(a).toMatchObject({ state: "closed", maker: null, primary: false });
});

it("asks for a reload of a site whose open tab the widget did not reach", () => {
  const [, a] = rows({
    sites: [site(BUILT_IN), site("https://a.test", { unreachedTabs: 2 })],
  });
  expect(a).toMatchObject({ state: "reload", action: "goToTab", unreachedTabs: 2, maker: null });
});

it("shows the site of the setup as setting up and turns the other buttons off", () => {
  const all = rows({
    connected: [{ origin: BUILT_IN, privateWindow: false, makers: [kestrel, harbor] }],
    setup: { site: { origin: BUILT_IN, privateWindow: false }, origin: null },
  });
  expect(all[0]).toMatchObject({
    origin: BUILT_IN,
    state: "setup",
    action: "finish",
    maker: null,
    primary: true,
  });
  expect(all).toHaveLength(3);
  for (const row of all.slice(1)) expect(row.blocked).toBe(SETUP_BLOCKS);
});

it("adds a row at the top for a setup's site that the list does not have", () => {
  const all = rows({
    setup: {
      site: { origin: "https://off.test", privateWindow: false },
      origin: null,
    },
  });
  expect(all.map((row) => [row.origin, row.state])).toEqual([
    ["https://off.test", "setup"],
    [BUILT_IN, "closed"],
    ["https://a.test", "closed"],
    ["https://b.test", "closed"],
  ]);
  expect(
    rows({
      setup: { site: { origin: BUILT_IN, privateWindow: true }, origin: null },
    })[0],
  ).toMatchObject({ origin: BUILT_IN, privateWindow: true, state: "setup" });
});

const finishRows = (all: SwapSiteRow[]) =>
  all
    .filter((row) => row.action === "finish")
    .map((row) => [row.origin, row.blocked]);

describe("a swap setup has exactly one row with Finish in popup", () => {
  it("in the held start's row", () => {
    const all = rows({
      setup: { site: { origin: "https://a.test", privateWindow: false }, origin: null },
    });
    expect(finishRows(all)).toEqual([["https://a.test", null]]);
    expect(all).toHaveLength(3);
  });

  it("in the row of the answered start's site", () => {
    const all = rows({
      setup: {
        site: { origin: BUILT_IN, privateWindow: false },
        origin: BUILT_IN,
      },
    });
    expect(finishRows(all)).toEqual([[BUILT_IN, null]]);
    expect(all).toHaveLength(3);
  });

  it("in a row of its own, named Swap setup, when the wallet knows no site", () => {
    const all = rows({ setup: { site: null, origin: null } });
    expect(all[0]).toMatchObject({
      key: "setup",
      origin: null,
      privateWindow: null,
      state: "setup",
      action: "finish",
      blocked: null,
      primary: true,
    });
    expect(finishRows(all)).toHaveLength(1);
    for (const row of all.slice(1)) expect(row.blocked).toBe(SETUP_BLOCKS);
  });

  it("in a row of its own with the origin that the offer names", () => {
    const all = rows({ setup: { site: null, origin: "https://a.test" } });
    expect(all.map((row) => [row.key, row.origin, row.action])).toEqual([
      ["setup", "https://a.test", "finish"],
      [`false:${BUILT_IN}`, BUILT_IN, "open"],
      ["false:https://a.test", "https://a.test", "open"],
      ["true:https://b.test", "https://b.test", "open"],
    ]);
  });

  it("in the held start's row while another site's setup runs", () => {
    const all = rows({
      setup: { site: { origin: "https://b.test", privateWindow: true }, origin: BUILT_IN },
    });
    expect(finishRows(all)).toEqual([["https://b.test", null]]);
    expect(all.find((row) => row.origin === BUILT_IN)?.blocked).toBe(SETUP_BLOCKS);
  });

  it("with its button off while the engine is stopped", () => {
    for (const setup of [
      { site: null, origin: null },
      { site: { origin: BUILT_IN, privateWindow: false }, origin: null },
    ]) {
      const all = rows({ setup, engineRunning: false });
      expect(finishRows(all)).toEqual([[setup.site?.origin ?? null, ENGINE_STOPPED_TITLE]]);
      for (const row of all) expect(row.blocked).toBe(ENGINE_STOPPED_TITLE);
    }
  });

  it("and no such row without a setup", () => {
    expect(finishRows(rows())).toEqual([]);
  });
});

it("turns every button off while the engine is stopped", () => {
  for (const row of rows({ engineRunning: false }))
    expect(row.blocked).toBe(ENGINE_STOPPED_TITLE);
});

it("takes the default of the wallet's own window kind", () => {
  const [first] = rows({ defaultOrigin: "https://b.test", privateContext: true });
  expect(first).toMatchObject({ origin: "https://b.test", primary: true });
});
