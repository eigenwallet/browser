// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { engineSlice, extensionReconnected } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import {
  captchaFinished,
  captchaReopened,
  captchaSlice,
  websiteCaptchaDelivered,
} from "@/state/captchaSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import CaptchaDialogs from "./CaptchaDialogs";
import {
  clearWebsiteCaptchas,
  receiveWebsiteCaptcha,
} from "@/website/websiteCaptcha";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

const solveCaptcha = vi.fn();
vi.mock("@/engine-client/engine", () => ({
  solveCaptcha: () => solveCaptcha(),
}));

const SITE = "https://site.test";
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  isWidget: true,
}));
vi.mock("@/widgetTransport", () => ({
  widgetSite: () => ({ captchaUrl: `${SITE}/captcha.html` }),
}));

let container: HTMLDivElement;
let elsewhere: HTMLDivElement;
let root: Root;
const answers = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  elsewhere = document.createElement("div");
  elsewhere.textContent = "the rest of the wallet";
  document.body.appendChild(elsewhere);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  elsewhere.remove();
  clearWebsiteCaptchas();
  answers.mockClear();
  solveCaptcha.mockClear();
  vi.unstubAllGlobals();
});

function store() {
  return configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
    },
  });
}

function deliver(
  engine: ReturnType<typeof store>,
  request_id: string,
  required: boolean,
) {
  engine.dispatch(
    websiteCaptchaDelivered(
      receiveWebsiteCaptcha(
        {
          requestId: request_id,
          nonce: `nonce-${request_id}`,
          siteKey: "site-key",
          submitted: false,
          error: null,
        },
        answers,
      ),
    ),
  );
  engine.dispatch(challenge(request_id, required));
}

function challenge(request_id: string, required: boolean) {
  return engineEvent({
    channelName: "CaptchaChallenge",
    event: {
      request_id,
      site_key: "site-key",
      timeout_secs: 120,
      required,
      other_methods_running: false,
    },
  });
}

const modal = () =>
  document.querySelector('[role="dialog"][aria-modal="true"]');
const widget = () =>
  document.querySelector<HTMLIFrameElement>('[data-testid="captcha-frame"]');
const button = (testId: string) =>
  document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);

async function until(leaving: () => Element | null): Promise<void> {
  for (let wait = 0; wait < 40 && leaving() !== null; wait += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
}
const settle = () => until(modal);
const bar = () => button("captcha-reopen");

async function page(
  engine: ReturnType<typeof store>,
  onlyRequired = false,
): Promise<void> {
  await act(async () =>
    root.render(
      <Provider store={engine}>
        <CaptchaDialogs onlyRequired={onlyRequired} />
      </Provider>,
    ),
  );
}

it.each([true, false])(
  "sets a CAPTCHA aside and brings it back without answering it (required: %s)",
  async (required) => {
    const engine = store();
    await page(engine);
    await act(async () => deliver(engine, "first", required));

    expect(modal()).not.toBeNull();
    expect(widget()).not.toBeNull();
    expect(elsewhere.getAttribute("aria-hidden")).toBe("true");

    await act(async () => button("captcha-not-now")!.click());
    await settle();

    expect(modal()).toBeNull();
    expect(elsewhere.getAttribute("aria-hidden")).toBeNull();
    expect(engine.getState().captcha.captchaChallenges).toHaveLength(1);
    expect(widget()).toBeNull();
    expect(answers).not.toHaveBeenCalled();
    expect(solveCaptcha).not.toHaveBeenCalled();

    await act(async () => button("captcha-reopen")!.click());

    expect(modal()).not.toBeNull();
    expect(widget()).not.toBeNull();
    expect(answers).not.toHaveBeenCalled();
    expect(solveCaptcha).not.toHaveBeenCalled();
  },
);

it("sends the token of the website's CAPTCHA frame to the extension", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", true));

  expect(widget()?.src).toBe(`${SITE}/captcha.html`);
  const child = widget()!.contentWindow!;
  const posted = vi.fn();
  child.postMessage = posted;
  const message = (data: unknown) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { data, origin: SITE, source: child }),
      );
    });
  await message({ type: "ready" });
  const [request] = posted.mock.calls[0] as [
    { nonce: string; siteKey: string },
  ];
  expect(request.siteKey).toBe("site-key");
  await message({ type: "token", nonce: request.nonce, token: "solved" });

  expect(answers).toHaveBeenCalledOnce();
  expect(answers).toHaveBeenCalledWith({
    nonce: "nonce-first",
    kind: "token",
    token: "solved",
  });
  expect(solveCaptcha).not.toHaveBeenCalled();
});

const expired = (request_id: string) =>
  captchaFinished({
    request_id,
    resolution: { type: "Failed", content: "The CAPTCHA challenge timed out" },
  });

it("keeps the failure and the next CAPTCHA of a set-aside dial out of the way", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();

  await act(async () => void engine.dispatch(expired("first")));
  await settle();

  await until(bar);
  expect(modal()).toBeNull();
  expect(bar()).toBeNull();

  await act(async () => deliver(engine, "second", false));

  expect(modal()).toBeNull();
  expect(bar()).not.toBeNull();

  await act(async () => void engine.dispatch(expired("second")));
  await act(async () => deliver(engine, "third", true));

  expect(modal()).not.toBeNull();
  expect(answers).not.toHaveBeenCalled();
});

it("shows the failure of a CAPTCHA the person opened again", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();
  await act(async () => button("captcha-reopen")!.click());

  await act(async () => void engine.dispatch(expired("first")));

  expect(modal()).not.toBeNull();
  expect(
    document.querySelector('[data-testid="captcha-failure-dialog"]'),
  ).not.toBeNull();
});

it("opens a CAPTCHA the person set aside when a swap starts", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();
  expect(modal()).toBeNull();

  await act(async () =>
    engine.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "flow",
          step: { type: "Starting", content: { swap_id: "swap" } },
          answered: false,
        },
      }),
    ),
  );

  expect(modal()).not.toBeNull();
  expect(widget()).not.toBeNull();
  expect(answers).not.toHaveBeenCalled();
});

const startStep = (flow_id: string, type: "Starting" | "Run") =>
  engineEvent({
    channelName: "SwapStart",
    event: {
      flow_id,
      step: { type, content: { swap_id: "swap" } },
      answered: false,
    },
  });
const failureDialog = () =>
  document.querySelector('[data-testid="captcha-failure-dialog"]');
const escape = () =>
  act(async () =>
    modal()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );

it("sets a CAPTCHA aside during a swap start and keeps it aside", async () => {
  const engine = store();
  await page(engine);
  await act(async () => void engine.dispatch(startStep("flow", "Starting")));
  await act(async () => deliver(engine, "first", true));
  expect(modal()).not.toBeNull();

  await act(async () => button("captcha-not-now")!.click());
  await settle();

  expect(modal()).toBeNull();
  expect(bar()).not.toBeNull();

  await act(async () => void engine.dispatch(startStep("flow", "Run")));
  expect(modal()).toBeNull();
  expect(bar()).not.toBeNull();
  expect(answers).not.toHaveBeenCalled();
});

it("sets a CAPTCHA aside on Escape and moves the focus to the bar", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));

  await escape();
  await settle();

  expect(modal()).toBeNull();
  expect(document.activeElement).toBe(bar());
  expect(answers).not.toHaveBeenCalled();
});

it("opens the swap form's CAPTCHA when the page asks for it", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", true));
  await act(async () => button("captcha-not-now")!.click());
  await settle();

  await act(async () => void engine.dispatch(captchaReopened()));

  expect(modal()).not.toBeNull();
  expect(widget()).not.toBeNull();
});

it("opens the CAPTCHA that a retry asks for, after an earlier Not now", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "background", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();
  await act(async () => void engine.dispatch(expired("background")));
  await until(bar);

  await act(async () => deliver(engine, "swap", true));
  await act(async () => void engine.dispatch(expired("swap")));
  expect(failureDialog()).not.toBeNull();

  solveCaptcha.mockResolvedValueOnce(undefined);
  await act(async () => button("captcha-retry")!.click());
  await act(async () => deliver(engine, "retry", false));

  expect(modal()).not.toBeNull();
  expect(widget()).not.toBeNull();
  expect(bar()).toBeNull();
});

it("keeps the failure dialog open on Escape while a retry runs", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "swap", true));
  await act(async () => void engine.dispatch(expired("swap")));

  let refuse!: (reason: Error) => void;
  solveCaptcha.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = reject;
      }),
  );
  await act(async () => button("captcha-retry")!.click());
  await escape();

  expect(failureDialog()).not.toBeNull();

  await act(async () => refuse(new Error("The maker is offline")));

  expect(failureDialog()?.textContent).toContain("The maker is offline");

  await escape();
  await settle();
  expect(modal()).toBeNull();
});

it("keeps a CAPTCHA no start waits for out of the extension dialog", async () => {
  const engine = store();
  await page(engine, true);
  await act(async () => deliver(engine, "background", false));

  expect(modal()).toBeNull();
  expect(bar()).toBeNull();

  await act(async () => deliver(engine, "swap", true));

  expect(modal()).not.toBeNull();
  expect(widget()).not.toBeNull();
});

it("opens a CAPTCHA in the extension dialog when a swap start waits for it", async () => {
  const engine = store();
  await page(engine, true);
  await act(async () => deliver(engine, "first", false));
  expect(modal()).toBeNull();

  await act(async () => void engine.dispatch(startStep("flow", "Starting")));

  expect(modal()).not.toBeNull();
  expect(widget()).not.toBeNull();
});

it("keeps a CAPTCHA failure out of the extension dialog when no start waits", async () => {
  const engine = store();
  await page(engine, true);
  await act(async () => deliver(engine, "swap", true));
  expect(modal()).not.toBeNull();

  await act(async () => void engine.dispatch(expired("swap")));
  await settle();

  expect(modal()).toBeNull();
  expect(failureDialog()).toBeNull();
});

it("ends a Not now when the extension connects again", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();

  await act(async () => void engine.dispatch(extensionReconnected()));
  await until(bar);
  await act(async () => deliver(engine, "second", false));

  expect(modal()).not.toBeNull();
  expect(bar()).toBeNull();
});

it("ends a Not now when a CAPTCHA is verified", async () => {
  const engine = store();
  await page(engine);
  await act(async () => deliver(engine, "first", false));
  await act(async () => button("captcha-not-now")!.click());
  await settle();
  await act(async () => void engine.dispatch(captchaReopened()));
  await act(async () => deliver(engine, "second", false));
  expect(engine.getState().captcha.captchaAside).toBeNull();

  await act(async () => button("captcha-not-now")!.click());
  await settle();
  await act(
    async () =>
      void engine.dispatch(
        captchaFinished({
          request_id: "first",
          resolution: { type: "Verified" },
        }),
      ),
  );

  expect(engine.getState().captcha.captchaAside).toBeNull();
});

it("puts the chip of a CAPTCHA set aside in the header that the page gives", async () => {
  const engine = store();
  const header = document.createElement("div");
  document.body.append(header);
  await act(async () =>
    root.render(
      <Provider store={engine}>
        <CaptchaDialogs barSlot={header} />
      </Provider>,
    ),
  );
  await act(async () => deliver(engine, "first", false));
  expect(header.textContent).toBe("");

  await act(async () => button("captcha-not-now")!.click());
  await settle();

  expect(header.contains(bar())).toBe(true);
  expect(document.activeElement).toBe(bar());
  expect(
    document.querySelector('[data-testid="captcha-set-aside"]'),
  ).toBeNull();

  await act(async () => bar()!.click());
  expect(modal()).not.toBeNull();
  expect(header.textContent).toBe("");
  header.remove();
});
