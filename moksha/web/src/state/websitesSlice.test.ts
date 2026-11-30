// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { store } from "./store";
import {
  connectedWebsitesChanged,
  selectConnectedOrigins,
  websiteRequestReceived,
  websiteReviewChanged,
  websitesSlice,
  websiteStartChanged,
} from "./websitesSlice";

const reduce = websitesSlice.reducer;
const review = {
  id: "review",
  origin: "https://site.test",
  command: {
    cmd: "resume_swap" as const,
    args: { swap_id: "swap", monero_nodes: [] },
  },
};
const start = {
  id: "start",
  origin: "https://site.test",
  lockSats: 1_000,
  step: "details" as const,
};

describe("websitesSlice", () => {
  it("holds the review and the start until the background page ends them", () => {
    let state = reduce(undefined, websiteReviewChanged(review));
    state = reduce(state, websiteStartChanged(start));
    expect(state).toMatchObject({ review, start });
    state = reduce(state, websiteReviewChanged(null));
    state = reduce(state, websiteStartChanged(null));
    expect(state).toMatchObject({ review: null, start: null });
  });

  it("counts the requests and names each connected origin once", () => {
    let state = reduce(undefined, websiteRequestReceived());
    state = reduce(state, websiteRequestReceived());
    state = reduce(
      state,
      connectedWebsitesChanged([
        { origin: "https://b.test", privateWindow: false },
        { origin: "https://a.test", privateWindow: false },
        { origin: "https://b.test", privateWindow: true },
      ]),
    );
    expect(state.requests).toBe(2);
    expect(selectConnectedOrigins({ websites: state })).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
  });
});

it("gives a wallet tab the background page's websites", () => {
  let owner = reduce(undefined, websiteReviewChanged(review));
  owner = reduce(owner, websiteStartChanged(start));
  owner = reduce(owner, websiteRequestReceived());
  owner = reduce(
    owner,
    connectedWebsitesChanged([{ origin: "https://site.test", privateWindow: true }]),
  );

  store.dispatch(
    walletUiStateReceived({ websites: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().websites).toEqual(owner);
});
