// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CaptchaFrame, {
  PAGE_DEADLINE_MS,
  RENDER_DEADLINE_MS,
} from "@/CaptchaFrame";
import { CAPTCHA_TOKEN_LIMIT } from "@/widgetProtocol";

const SITE = "https://site.test";
const onToken = vi.fn();
let container: HTMLDivElement;
let root: Root;
let child: Window;
let posted: ReturnType<typeof vi.fn>;

const frame = () =>
  container.querySelector<HTMLIFrameElement>('[data-testid="captcha-frame"]')!;

const message = (data: unknown, origin = SITE, source: Window = child) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
  });

async function request() {
  await message({ type: "ready" });
  return posted.mock.calls.at(-1)![0] as { nonce: string };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <CaptchaFrame
        url={`${SITE}/captcha.html`}
        siteKey="key"
        onToken={onToken}
      />,
    ),
  );
  child = frame().contentWindow!;
  posted = vi.fn();
  child.postMessage = posted;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  onToken.mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const elapse = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

const retryButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry CAPTCHA",
  );

it("answers the frame's ready message with the challenge, for the website's origin only", async () => {
  await message({ type: "ready" });
  expect(posted).toHaveBeenCalledOnce();
  const [sent, target] = posted.mock.calls[0];
  expect(sent).toEqual({
    nonce: expect.any(String),
    siteKey: "key",
    theme: "light",
    size: "normal",
  });
  expect(target).toBe(SITE);
});

it("takes no message from another window, another origin or another request", async () => {
  await message({ type: "ready" }, SITE, window);
  await message({ type: "ready" }, "https://evil.test");
  expect(posted).not.toHaveBeenCalled();

  const { nonce } = await request();
  await message({ nonce, type: "token", token: "t" }, SITE, window);
  await message({ nonce, type: "token", token: "t" }, "https://evil.test");
  await message({ nonce: "another", type: "token", token: "t" });
  expect(onToken).not.toHaveBeenCalled();
});

it("sends on a token, and drops one that is too large or empty", async () => {
  const { nonce } = await request();
  await message({
    nonce,
    type: "token",
    token: "x".repeat(CAPTCHA_TOKEN_LIMIT + 1),
  });
  await message({ nonce, type: "token", token: "" });
  await message({ nonce, type: "token", token: 7 });
  expect(onToken).not.toHaveBeenCalled();

  await message({ nonce, type: "token", token: "the-token" });
  expect(onToken.mock.calls).toEqual([["the-token"]]);
});

it("gives the frame room while hCaptcha's challenge is open", async () => {
  const { nonce } = await request();
  const height = () => parseFloat(getComputedStyle(frame()).height);
  const closed = height();
  await message({ nonce, type: "challenge", open: true });
  expect(height()).toBeGreaterThan(closed);
  await message({ nonce, type: "challenge", open: false });
  expect(height()).toBe(closed);
});

it("says when the CAPTCHA expired or failed, and offers a retry", async () => {
  const { nonce } = await request();
  await message({ nonce, type: "expired" });
  expect(container.textContent).toContain("The CAPTCHA expired");

  await message({ nonce, type: "error", error: "rate-limited" });
  expect(container.textContent).toContain("(rate-limited)");
  expect(container.textContent).toContain("Retry CAPTCHA");
});

it("says the website's CAPTCHA page did not load when it never says ready, and offers a retry", async () => {
  await elapse(PAGE_DEADLINE_MS - 1);
  expect(container.textContent).toContain("Loading the CAPTCHA");
  expect(retryButton()).toBeUndefined();

  await elapse(1);
  expect(container.textContent).toContain(
    "The swap website's CAPTCHA page did not load.",
  );
  expect(retryButton()).toBeDefined();
});

it("says the website's CAPTCHA page showed no CAPTCHA when it says ready and then nothing", async () => {
  await request();
  await elapse(RENDER_DEADLINE_MS - 1);
  expect(container.textContent).not.toContain("did not show a CAPTCHA");

  await elapse(1);
  expect(container.textContent).toContain(
    "The swap website's CAPTCHA page did not show a CAPTCHA.",
  );
  expect(retryButton()).toBeDefined();
});

it("keeps hCaptcha's own failure rather than replacing it with a deadline", async () => {
  const { nonce } = await request();
  await message({ type: "error", nonce, error: "rate-limited" });
  expect(container.textContent).toContain("(rate-limited)");
  await elapse(RENDER_DEADLINE_MS * 2);
  expect(container.textContent).toContain("(rate-limited)");
  expect(container.textContent).not.toContain("did not show a CAPTCHA");
});

it("takes the deadline's error back when the CAPTCHA renders late", async () => {
  const { nonce } = await request();
  await elapse(RENDER_DEADLINE_MS);
  expect(container.textContent).toContain("did not show a CAPTCHA");

  await message({ type: "rendered", nonce });
  expect(container.textContent).not.toContain("did not show a CAPTCHA");
  expect(retryButton()).toBeUndefined();
});

it("arms the deadline again when the CAPTCHA page says ready a second time", async () => {
  await request();
  await elapse(RENDER_DEADLINE_MS);
  expect(container.textContent).toContain("did not show a CAPTCHA");

  await message({ type: "ready" });
  expect(container.textContent).not.toContain("did not show a CAPTCHA");
  await elapse(RENDER_DEADLINE_MS);
  expect(container.textContent).toContain("did not show a CAPTCHA");
});

it("shows no error when the website's CAPTCHA page renders in time", async () => {
  const { nonce } = await request();
  await message({ type: "rendered", nonce });
  await elapse(RENDER_DEADLINE_MS * 2);
  expect(container.textContent).not.toContain("did not show a CAPTCHA");
  expect(container.textContent).not.toContain("did not load");
});

it("shows no error when the website's CAPTCHA page says ready in time", async () => {
  await elapse(PAGE_DEADLINE_MS - 1);
  await request();
  await elapse(PAGE_DEADLINE_MS);
  expect(container.textContent).not.toContain("did not load");
  expect(retryButton()).toBeUndefined();
});

it("takes back the error when the website's CAPTCHA page says ready after its deadline", async () => {
  await elapse(PAGE_DEADLINE_MS);
  expect(container.textContent).toContain("did not load");
  expect(retryButton()).toBeDefined();

  await message({ type: "ready" });
  expect(posted).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain("did not load");
  expect(retryButton()).toBeUndefined();
});

it("gives each retried frame a fresh deadline", async () => {
  await elapse(PAGE_DEADLINE_MS);
  await act(async () => retryButton()!.click());
  expect(retryButton()).toBeUndefined();

  await elapse(PAGE_DEADLINE_MS - 1);
  expect(container.textContent).not.toContain("did not load");
  await elapse(1);
  expect(container.textContent).toContain("did not load");
});
