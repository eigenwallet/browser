import { configureStore } from "@reduxjs/toolkit";
import { expect, it } from "vitest";
import browserSwapsReducer, {
  swapStartStepReceived,
} from "./browserSwapsSlice";
import browserTakerReducer, {
  captchaChallengeReceived,
  captchaSetAside,
} from "./browserTakerSlice";
import { selectCaptchaDialogOpen } from "./captchaAside";

function store() {
  return configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
    },
  });
}
const open = (engine: ReturnType<typeof store>) =>
  selectCaptchaDialogOpen(engine.getState());

it("counts a CAPTCHA as open until the person sets it aside", () => {
  const engine = store();
  expect(open(engine)).toBe(false);

  engine.dispatch(
    captchaChallengeReceived({
      request_id: "dial",
      site_key: "site-key",
      timeout_secs: 120,
      required: false,
      other_methods_running: false,
      received_at_ms: 0,
    }),
  );
  expect(open(engine)).toBe(true);

  engine.dispatch(captchaSetAside({ request_id: "dial", starts: [] }));
  expect(open(engine)).toBe(false);

  engine.dispatch(
    swapStartStepReceived({
      flow_id: "flow",
      step: { type: "Starting", content: { swap_id: "swap" } },
      answered: false,
    }),
  );
  expect(open(engine)).toBe(true);
});
