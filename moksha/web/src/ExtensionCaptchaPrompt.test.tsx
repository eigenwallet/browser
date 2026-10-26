// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ExtensionCaptchaPrompt from "./ExtensionCaptchaPrompt";
import { extensionCaptchas } from "./connectedCaptcha";
import { websiteConnected } from "./extensionConnections";

afterEach(() => {
  extensionCaptchas.sync([], async () => {});
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("shows a website prompt without an iframe and cancels through the shared registry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("browser", { runtime: { sendMessage } });
  vi.stubEnv("VITE_SITE_URL", "https://configured.test/");
  const answer = vi.fn(async () => {});
  extensionCaptchas.sync(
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
  let disconnect: (() => void) | undefined;
  try {
    await act(async () =>
      root.render(<ExtensionCaptchaPrompt requestId="pending" />),
    );
    expect(rootElement.textContent).toContain(
      "Complete it on the swap website.",
    );
    expect(rootElement.querySelector("iframe, script")).toBeNull();
    expect(rootElement.textContent).toContain("Open configured.test");
    await act(async () => rootElement.querySelector("button")!.click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://configured.test",
    });
    await act(async () => {
      disconnect = websiteConnected("https://connected.test", false);
    });
    expect(rootElement.textContent).toContain("Open connected.test");
    await act(async () => rootElement.querySelector("button")!.click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://connected.test",
    });
    await act(async () =>
      [...rootElement.querySelectorAll("button")]
        .find((button) => button.textContent === "Cancel connection")!
        .click(),
    );
    expect(answer).toHaveBeenCalledWith("pending", undefined);
    expect(rootElement.textContent).toContain("Waiting for the maker");
    await act(async () => extensionCaptchas.sync([], answer));
    expect(rootElement.textContent).toBe("");
  } finally {
    await act(async () => {
      disconnect?.();
      root.unmount();
    });
  }
});
