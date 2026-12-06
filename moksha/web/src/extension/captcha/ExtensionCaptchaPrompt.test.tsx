// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import ExtensionCaptchaPrompt from "./ExtensionCaptchaPrompt";
import { createCaptchaRegistry } from "./connectedCaptcha";
import {
  captchaSlice,
  delegatedChallengesChanged,
  selectDelegatedChallenges,
} from "@/state/captchaSlice";
import { connectedWebsitesChanged, websitesSlice } from "@/state/websitesSlice";
import { engineSlice } from "@/state/engineSlice";
import {
  browserSettingsSlice,
  setPreferredSwapSite,
} from "@/state/browserSettingsSlice";

function button(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === text,
  );
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
}

function openButton(root: HTMLElement): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].filter((candidate) =>
    candidate.textContent?.startsWith("Open "),
  );
  if (found.length !== 1) {
    throw new Error(`Expected one website button, found ${found.length}`);
  }
  return found[0];
}

const cancel = vi.hoisted(() => ({
  submit: (_requestId: string): Promise<void> => {
    throw new Error("No registry");
  },
}));
vi.mock("@/engine-client/engine", () => ({
  cancelCaptcha: (requestId: string) => cancel.submit(requestId),
}));

function captchaStore() {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      captcha: captchaSlice.reducer,
    },
  });
  const registry = createCaptchaRegistry({
    get: () => selectDelegatedChallenges(store.getState()),
    set: (next) => store.dispatch(delegatedChallengesChanged(next)),
    subscribe: store.subscribe,
  });
  cancel.submit = registry.submit;
  return { store, registry };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  [
    "refuses the request",
    () => Promise.reject(new Error("Refused")),
    "Refused",
  ],
  [
    "gives no answer",
    () => Promise.resolve(undefined),
    "The extension did not open this website",
  ],
])(
  "shows the error when the background page %s",
  async (_name, reply, shown) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("browser", { runtime: { sendMessage: vi.fn(reply) } });
    vi.stubEnv("VITE_SITE_URL", "https://configured.test/");
    const { store, registry } = captchaStore();
    registry.sync(
      [
        {
          request_id: "pending",
          site_key: "key",
          required: true,
          timeout_secs: 120,
        },
      ],
      async () => {},
    );
    const rootElement = document.createElement("div");
    const root = createRoot(rootElement);
    try {
      await act(async () =>
        root.render(
          <Provider store={store}>
            <ExtensionCaptchaPrompt requestId="pending" onSetAside={() => {}} />
          </Provider>,
        ),
      );
      await act(async () => openButton(rootElement).click());
      expect(rootElement.querySelector('[role="alert"]')?.textContent).toBe(
        shown,
      );
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("shows a website prompt without an iframe and cancels through the shared registry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("browser", { runtime: { sendMessage } });
  vi.stubEnv("VITE_SITE_URL", "https://configured.test/");
  const answer = vi.fn(async () => {});
  const setAside = vi.fn();
  const { store, registry } = captchaStore();
  registry.sync(
    [
      {
        request_id: "pending",
        site_key: "key",
        required: true,
        timeout_secs: 120,
      },
    ],
    answer,
  );
  const rootElement = document.createElement("div");
  const root = createRoot(rootElement);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <ExtensionCaptchaPrompt requestId="pending" onSetAside={setAside} />
        </Provider>,
      ),
    );
    await act(async () => button(rootElement, "Not now").click());
    expect(setAside).toHaveBeenCalledOnce();
    expect(answer).not.toHaveBeenCalled();
    expect(rootElement.textContent).toContain(
      "Complete it on the swap website.",
    );
    expect(rootElement.querySelector("iframe, script")).toBeNull();
    expect(rootElement.textContent).toContain("Open configured.test");
    await act(async () => openButton(rootElement).click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://configured.test",
    });
    await act(async () => {
      store.dispatch(setPreferredSwapSite("https://picked.test"));
    });
    expect(rootElement.textContent).toContain("Open picked.test");
    await act(async () => openButton(rootElement).click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://picked.test",
    });
    await act(async () => {
      store.dispatch(
        connectedWebsitesChanged([
          {
            origin: "https://connected.test",
            privateWindow: false,
            makers: [{ label: "Maker", peerId: "12D3KooWMaker" }],
          },
        ]),
      );
    });
    expect(rootElement.textContent).toContain("Open connected.test");
    await act(async () => openButton(rootElement).click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://connected.test",
    });
    await act(async () => button(rootElement, "Cancel connection").click());
    expect(answer).toHaveBeenCalledWith("pending", undefined);
    expect(rootElement.textContent).toContain("Waiting for the maker");
    await act(async () => registry.sync([], answer));
    expect(rootElement.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});
