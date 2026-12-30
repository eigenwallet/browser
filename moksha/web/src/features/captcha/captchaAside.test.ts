import { configureStore } from "@reduxjs/toolkit";
import { expect, it } from "vitest";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import {
  captchaSetAside,
  captchaSlice,
  selectCaptchaAside,
  selectCaptchaChallenges,
} from "@/state/captchaSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { keptAside, selectStarts } from "./captchaAside";

function store() {
  return configureStore({
    reducer: {
      captcha: captchaSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
    },
  });
}
function open(engine: ReturnType<typeof store>) {
  const state = engine.getState();
  const challenge = selectCaptchaChallenges(state)[0];
  return (
    challenge !== undefined &&
    !keptAside(selectCaptchaAside(state), selectStarts(state), challenge)
  );
}

it("counts a CAPTCHA as open until the person sets it aside", () => {
  const engine = store();
  expect(open(engine)).toBe(false);

  engine.dispatch(
    engineEvent({
      channelName: "CaptchaChallenge",
      event: {
        request_id: "dial",
        site_key: "site-key",
        maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
        timeout_secs: 120,
        required: false,
        other_methods_running: false,
      },
    }),
  );
  expect(open(engine)).toBe(true);

  engine.dispatch(captchaSetAside({ request_id: "dial", starts: [] }));
  expect(open(engine)).toBe(false);

  engine.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "flow",
        step: { type: "Starting", content: { swap_id: "swap" } },
        answered: false,
      },
    }),
  );
  expect(open(engine)).toBe(true);
});
