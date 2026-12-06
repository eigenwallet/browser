// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { SwapDriverKind } from "gui-shared/models";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { engineDeathReceived } from "./engineSlice";
import { browserWalletChanged, selectPreRunStartFlow } from "./swapsSlice";
import { SETUP_BLOCKS, swapSiteRows } from "@/extension/home/swapSiteRows";
import { store } from "./store";
import {
  connectedWebsites,
  connectedWebsitesChanged,
  selectConnectedOrigins,
  selectSetupRowSite,
  websitesSlice,
  websiteStartChanged,
} from "./websitesSlice";

const reduce = websitesSlice.reducer;
const start = {
  id: "start",
  origin: "https://site.test",
  privateWindow: false,
  maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
  enteredSats: 1_000,
  step: "details" as const,
};
const kestrel = { label: "Kestrel", peerId: "12D3KooWKestrel" };
const harbor = { label: "Harbor", peerId: "12D3KooWHarbor" };

describe("websitesSlice", () => {
  it("holds the start until the background page ends it", () => {
    let state = reduce(undefined, websiteStartChanged(start));
    expect(state).toMatchObject({ start });
    state = reduce(state, websiteStartChanged(null));
    expect(state).toMatchObject({ start: null });
  });

  it("names each connected origin once", () => {
    const state = reduce(
      undefined,
      connectedWebsitesChanged([
        { origin: "https://b.test", privateWindow: false, makers: [kestrel] },
        { origin: "https://a.test", privateWindow: false, makers: [kestrel] },
        { origin: "https://b.test", privateWindow: true, makers: [harbor] },
      ]),
    );
    expect(selectConnectedOrigins({ websites: state })).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
  });
});

describe("connectedWebsites", () => {
  it("gives each origin and window scope one entry, with each maker once", () => {
    expect(
      connectedWebsites([
        { origin: "https://a.test", privateWindow: false, maker: kestrel },
        { origin: "https://b.test", privateWindow: false, maker: harbor },
        {
          origin: "https://a.test",
          privateWindow: false,
          maker: { label: "Other name", peerId: kestrel.peerId },
        },
        { origin: "https://a.test", privateWindow: true, maker: kestrel },
        { origin: "https://a.test", privateWindow: false, maker: harbor },
      ]),
    ).toEqual([
      { origin: "https://a.test", privateWindow: false, makers: [kestrel, harbor] },
      { origin: "https://b.test", privateWindow: false, makers: [harbor] },
      { origin: "https://a.test", privateWindow: true, makers: [kestrel] },
    ]);
  });

  it("keeps only the maker's name and peer ID", () => {
    const maker = { ...kestrel, address: "/dns4/maker.test/tcp/1", routes: [] };
    expect(
      connectedWebsites([
        { origin: "https://a.test", privateWindow: false, maker },
      ])[0].makers,
    ).toEqual([kestrel]);
  });
});

it("gives a wallet tab the background page's websites", () => {
  let owner = reduce(undefined, websiteStartChanged(start));
  owner = reduce(
    owner,
    connectedWebsitesChanged([
      { origin: "https://site.test", privateWindow: true, makers: [kestrel] },
    ]),
  );

  store.dispatch(
    walletUiStateReceived({ websites: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().websites).toEqual(owner);
});

describe("the site of a swap setup", () => {
  const site = () => store.getState().websites.setupSite;
  const hold = () => store.dispatch(websiteStartChanged(start));
  const answer = () => store.dispatch(websiteStartChanged(null));
  const step = (flowId: string, swapId: string, type: "Starting" | "Run") =>
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: { flow_id: flowId, step: { type, content: { swap_id: swapId } } },
      } as never),
    );
  const driver = (swapId: string, flowId: string, type: string) =>
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: swapId,
          kind: SwapDriverKind.Start,
          flow_id: flowId,
          transition: { type },
        },
      } as never),
    );
  const SITE = { origin: start.origin, privateWindow: start.privateWindow };

  it("stays from the held start until the swap runs", () => {
    hold();
    expect(site()).toEqual(SITE);
    driver("swap-run", "flow-run", "Started");
    answer();
    expect(site()).toEqual(SITE);
    step("flow-run", "swap-run", "Starting");
    expect(site()).toEqual(SITE);
    step("flow-run", "swap-run", "Run");
    expect(site()).toBeNull();
  });

  it("ends when the popup closes before the start", () => {
    hold();
    answer();
    expect(site()).toBeNull();
  });

  it("ends when the setup fails or is cancelled", () => {
    for (const end of ["Failed", "Cancelled", "StoppedBeforeLock"]) {
      hold();
      driver(`swap-${end}`, `flow-${end}`, "Started");
      answer();
      step(`flow-${end}`, `swap-${end}`, "Starting");
      expect(site()).toEqual(SITE);
      driver(`swap-${end}`, `flow-${end}`, end);
      expect(site()).toBeNull();
    }
  });

  it("ends when the person declines the offer", () => {
    hold();
    step("flow-declined", "swap-declined", "Starting");
    answer();
    expect(site()).toEqual(SITE);
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "flow-declined",
          step: {
            type: "Approve",
            content: { details: { swap_id: "swap-declined" }, answer: false },
          },
        },
      } as never),
    );
    expect(site()).toBeNull();
  });

  it("ends when another wallet opens", () => {
    hold();
    step("flow-wallet", "swap-wallet", "Starting");
    answer();
    expect(site()).toEqual(SITE);
    store.dispatch(browserWalletChanged());
    expect(site()).toBeNull();
  });

  it("is unknown when the held start ends before the engine's first step", () => {
    hold();
    answer();
    driver("swap-early", "flow-early", "Started");
    step("flow-early", "swap-early", "Starting");
    expect(site()).toBeNull();
    expect(selectPreRunStartFlow(store.getState())).not.toBeNull();
    const rows = swapSiteRows({
      sites: [
        {
          origin: start.origin,
          privateWindow: false,
          enabled: true,
          standard: false,
          unreachedTabs: 0,
        },
      ],
      connected: [],
      setup: { site: selectSetupRowSite(store.getState()), origin: null },
      engineRunning: true,
      defaultOrigin: start.origin,
      privateContext: false,
    });
    expect(rows.map((row) => [row.origin, row.action, row.blocked])).toEqual([
      [null, "finish", null],
      [start.origin, "open", SETUP_BLOCKS],
    ]);
    driver("swap-early", "flow-early", "Cancelled");
  });

  it("stays the running setup's site while a second start is held and after it", () => {
    const B = { ...start, id: "start-b", origin: "https://b.test" };
    const rowSite = () => selectSetupRowSite(store.getState());
    hold();
    driver("swap-a", "flow-a", "Started");
    step("flow-a", "swap-a", "Starting");
    answer();
    expect(site()).toEqual(SITE);
    store.dispatch(websiteStartChanged(B));
    expect(site()).toEqual(SITE);
    expect(rowSite()).toMatchObject({ origin: B.origin });
    store.dispatch(websiteStartChanged(null));
    expect(site()).toEqual(SITE);
    expect(rowSite()).toEqual(SITE);
    driver("swap-a", "flow-a", "Cancelled");
    expect(site()).toBeNull();
    expect(rowSite()).toBeNull();
  });

  it("takes the held start's site when the running setup ends while it is held", () => {
    const B = { ...start, id: "start-b", origin: "https://b.test" };
    hold();
    driver("swap-a", "flow-a", "Started");
    step("flow-a", "swap-a", "Starting");
    answer();
    store.dispatch(websiteStartChanged(B));
    driver("swap-a", "flow-a", "Cancelled");
    expect(site()).toEqual({ origin: B.origin, privateWindow: false });
    store.dispatch(websiteStartChanged(null));
    expect(site()).toBeNull();
  });

  it("ends when the engine stops", () => {
    hold();
    expect(site()).toEqual(SITE);
    store.dispatch(engineDeathReceived({ reason: "RuntimeError: unreachable" }));
    expect(site()).toBeNull();
  });
});
