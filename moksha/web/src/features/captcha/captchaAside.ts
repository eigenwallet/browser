import type { SwapsState } from "@/state/swapsSlice";
import {
  type BrowserCaptchaChallenge,
  type CaptchaAside,
  type CaptchaState,
  selectCaptchaAside,
  selectCaptchaChallenges,
} from "@/state/captchaSlice";

interface CaptchaPlacementState {
  captcha: CaptchaState;
  swaps: Pick<SwapsState, "startFlows">;
}

export const selectStarts = (state: CaptchaPlacementState) =>
  Object.entries(state.swaps.startFlows)
    .filter(([, flow]) => flow.request.step.type !== "Run")
    .map(([flowId]) => flowId);

export function keptAside(
  aside: CaptchaAside | null,
  starts: string[],
  check: BrowserCaptchaChallenge,
): boolean {
  if (aside === null) return false;
  if (starts.some((flowId) => !aside.starts.includes(flowId))) return false;
  return check.request_id === aside.request_id || !check.required;
}

export function selectCaptchaDialogOpen(
  state: CaptchaPlacementState,
): boolean {
  const challenge = selectCaptchaChallenges(state)[0];
  return (
    challenge !== undefined &&
    !keptAside(selectCaptchaAside(state), selectStarts(state), challenge)
  );
}
