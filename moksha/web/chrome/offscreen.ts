import {
  OFFSCREEN_CHECK,
  OFFSCREEN_FAILED,
  OFFSCREEN_IDLE,
  OFFSCREEN_PING,
} from "./protocol";
import { nextRestartDelay } from "../src/background/restartBackoff";
import { installPlatformBridge } from "./platformBridge";

const CONFIRMED = "__mokshaOffscreenDocument";

const CONFIRM_INTERVAL_CAP_MS = 5_000;

async function confirmed(): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = (await chrome.runtime.sendMessage({
        type: OFFSCREEN_CHECK,
      })) as { offscreen?: boolean; retry?: boolean } | undefined;
      if (answer !== undefined && answer.retry !== true)
        return answer.offscreen === true;
    } catch {
    }
    const wait = Math.min(200 * (attempt + 1), CONFIRM_INTERVAL_CAP_MS);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function answerPings(ready: boolean, walletIdle: () => Promise<boolean>): void {
  chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
    const type = (message as { type?: string } | undefined)?.type;
    if (type === OFFSCREEN_PING) respond({ ready });
    else if (type === OFFSCREEN_IDLE) void walletIdle().then(respond, () => respond(false));
    else return undefined;
    return true;
  });
}

void (async () => {
  try {
    if (!(await confirmed())) {
      document.body.textContent =
        "This page belongs to the Eigenwallet extension's background and cannot be opened in a tab.";
      return;
    }
    (globalThis as unknown as Record<string, unknown>)[CONFIRMED] = true;
    await installPlatformBridge();
    const { walletIdle } = await import("../src/background/background");
    answerPings(true, walletIdle);
  } catch (error) {
    console.error("The wallet failed to start in the offscreen document", error);
    answerPings(false, async () => true);
    void chrome.runtime.sendMessage({ type: OFFSCREEN_FAILED }).catch(() => {});
    setTimeout(() => location.reload(), nextRestartDelay());
  }
})();
