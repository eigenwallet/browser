import type { BrowserSwapsState } from "./browserSwapsSlice";
import type {
  BrowserCaptchaChallenge,
  BrowserTakerState,
  CaptchaAside,
} from "./browserTakerSlice";

interface CaptchaState {
  browserTaker: Pick<BrowserTakerState, "captchaChallenges" | "captchaAside">;
  browserSwaps: Pick<BrowserSwapsState, "startFlows">;
}

export const selectStarts = (state: CaptchaState) =>
  Object.entries(state.browserSwaps.startFlows)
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

export function selectCaptchaDialogOpen(state: CaptchaState): boolean {
  const challenge = state.browserTaker.captchaChallenges[0];
  return (
    challenge !== undefined &&
    !keptAside(state.browserTaker.captchaAside, selectStarts(state), challenge)
  );
}
