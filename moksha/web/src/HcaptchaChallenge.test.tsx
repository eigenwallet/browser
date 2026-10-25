import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import browserTakerReducer, {
  captchaChallengeReceived,
  captchaFinished,
} from "./browserTakerSlice";
import {
  CAPTCHA_EXPIRED_ERROR,
  CAPTCHA_EXPIRY_GRACE_SECS,
  HcaptchaChallengeView,
  HcaptchaFailure,
  hcaptchaAutoRetryDelayMs,
  loadHcaptcha,
  renderHcaptcha,
  startCaptchaExpiryBackstop,
  type HcaptchaApi,
} from "./HcaptchaChallenge";

vi.mock("./engine", () => ({ resolveCaptcha: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hCaptcha widget", () => {
  it("retries a transient hCaptcha error a few times before showing it", () => {
    expect(hcaptchaAutoRetryDelayMs("network-error", 0)).toBe(1_000);
    expect(hcaptchaAutoRetryDelayMs("internal-error", 3)).toBe(8_000);
    expect(hcaptchaAutoRetryDelayMs("network-error", 4)).toBeNull();
    expect(hcaptchaAutoRetryDelayMs("rate-limited", 0)).toBeNull();
    expect(hcaptchaAutoRetryDelayMs("challenge-error", 0)).toBeNull();
  });

  it("waits for hCaptcha's API-ready callback before resolving", async () => {
    const api: HcaptchaApi = {
      render: vi.fn(() => 17),
      reset: vi.fn(),
      remove: vi.fn(),
    };
    const script = {
      addEventListener: vi.fn(),
      remove: vi.fn(),
      id: "",
      src: "",
      async: false,
      defer: false,
      crossOrigin: "",
    } as unknown as HTMLScriptElement;
    const hcaptchaWindow: {
      hcaptcha?: HcaptchaApi;
      mokshaHcaptchaLoaded?: () => void;
    } = {};
    const appendChild = vi.fn(() => {
      expect(script.src).toContain(
        "onload=mokshaHcaptchaLoaded&render=explicit",
      );
      hcaptchaWindow.hcaptcha = api;
      hcaptchaWindow.mokshaHcaptchaLoaded?.();
      return script;
    });
    vi.stubGlobal("window", hcaptchaWindow);
    vi.stubGlobal("document", {
      querySelector: vi.fn(() => null),
      createElement: vi.fn(() => script),
      head: { appendChild },
    });

    await expect(loadHcaptcha()).resolves.toBe(api);
    expect(appendChild).toHaveBeenCalledWith(script);
  });

  it("gives up on a script request that never loads and never errors", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const module = await import("./HcaptchaChallenge");
    const script = {
      addEventListener: vi.fn(),
      remove: vi.fn(),
      id: "",
      src: "",
      async: false,
      defer: false,
      crossOrigin: "",
    } as unknown as HTMLScriptElement;
    const hcaptchaWindow: { mokshaHcaptchaLoaded?: () => void } = {};
    vi.stubGlobal("window", hcaptchaWindow);
    vi.stubGlobal("document", {
      querySelector: vi.fn(() => null),
      createElement: vi.fn(() => script),
      head: { appendChild: vi.fn() },
    });

    const load = module.loadHcaptcha();
    const settled = expect(load).rejects.toThrow(
      module.HCAPTCHA_UNREACHABLE_ERROR,
    );
    await vi.advanceTimersByTimeAsync(module.HCAPTCHA_LOAD_TIMEOUT_MS - 1);
    expect(hcaptchaWindow.mokshaHcaptchaLoaded).toBeTypeOf("function");
    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect(script.remove).toHaveBeenCalledOnce();
    expect(hcaptchaWindow.mokshaHcaptchaLoaded).toBeUndefined();
    expect(module.loadHcaptcha()).not.toBe(load);
    expect(document.head.appendChild).toHaveBeenCalledTimes(2);
  });

  it("passes the site key and forwards every terminal widget callback", () => {
    const token = vi.fn();
    const expired = vi.fn();
    const failed = vi.fn();
    const api: HcaptchaApi = {
      render: vi.fn(() => 17),
      reset: vi.fn(),
      remove: vi.fn(),
    };
    const remove = renderHcaptcha(
      api,
      {} as HTMLElement,
      "site-key",
      "dark",
      "compact",
      token,
      expired,
      failed,
    );
    const options = vi.mocked(api.render).mock.calls[0][1];

    expect(options.sitekey).toBe("site-key");
    expect(options.theme).toBe("dark");
    expect(options.size).toBe("compact");
    options.callback("single-use-token");
    options["expired-callback"]();
    options["error-callback"]("network-error");
    remove();

    expect(token).toHaveBeenCalledWith("single-use-token");
    expect(api.reset).toHaveBeenCalledWith(17);
    expect(expired).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledWith("network-error");
    expect(api.remove).toHaveBeenCalledWith(17);
  });

  it("expires locally into the same failed state as an engine result", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const challenge = {
      request_id: "captcha-request",
      site_key: "site-key",
      timeout_secs: 3,
      required: true,
      received_at_ms: Date.now(),
    };
    let state = browserTakerReducer(
      undefined,
      captchaChallengeReceived(challenge),
    );
    const expire = vi.fn(() => {
      state = browserTakerReducer(
        state,
        captchaFinished({
          request_id: challenge.request_id,
          resolution: { type: "Failed", content: CAPTCHA_EXPIRED_ERROR },
        }),
      );
    });
    const stop = startCaptchaExpiryBackstop(challenge, expire);

    vi.advanceTimersByTime((3 + CAPTCHA_EXPIRY_GRACE_SECS) * 1_000 - 1);
    expect(expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(expire).toHaveBeenCalledOnce();
    expect(state.captchaChallenges).toEqual([]);
    expect(state.captchaError).toBe(CAPTCHA_EXPIRED_ERROR);
    stop();
  });

  it("renders the contents of the shared CAPTCHA dialog", () => {
    const markup = renderToStaticMarkup(
      <HcaptchaChallengeView
        submitting={false}
        error={null}
        widget={<div data-testid="hcaptcha-widget" />}
        onCancel={() => {}}
      />,
    );

    expect(markup).toContain('data-testid="captcha-dialog"');
    expect(markup).toContain('data-testid="captcha-heading"');
    expect(markup).toContain('data-testid="captcha-challenge"');
    expect(markup).toContain('data-testid="hcaptcha-widget"');
    expect(markup).toContain("Complete this CAPTCHA to connect to the maker.");
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain("MuiBackdrop");
  });

  it("shows inline verification and failure states", () => {
    const verifying = renderToStaticMarkup(
      <HcaptchaChallengeView
        submitting
        error={null}
        widget={null}
        onCancel={() => {}}
      />,
    );
    const failed = renderToStaticMarkup(
      <HcaptchaFailure error="rejected" onRetry={() => {}} />,
    );

    expect(verifying).toContain('data-testid="captcha-verifying"');
    expect(verifying).toContain("Verifying the CAPTCHA with the maker…");
    expect(failed).toContain('data-testid="captcha-failure"');
    expect(failed).toContain("Last attempt: rejected");
    expect(failed).toContain("Waiting for the next maker connection attempt");
    expect(failed).toContain("Retry now");
  });
});
