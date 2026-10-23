import { describe, expect, it } from "vitest";
import {
  captchaFrameUrl,
  readCaptchaFrameMessage,
  readCaptchaFrameEvent,
} from "./captchaFrame";

describe("the extension CAPTCHA boundary", () => {
  it("puts only the public challenge parameters in the fragment", () => {
    const url = captchaFrameUrl(
      "https://captcha.example/captcha.html",
      "site-key",
      "nonce",
    );
    expect(url.search).toBe("");
    expect(new URLSearchParams(url.hash.slice(1)).get("siteKey")).toBe(
      "site-key",
    );
    expect(new URLSearchParams(url.hash.slice(1)).get("nonce")).toBe("nonce");
  });

  it.each([
    undefined,
    "http://captcha.example",
    "https://user:pass@captcha.example",
    "https://captcha.example/#extra",
    "https://captcha.example.invalid/captcha.html",
    "https://invalid/captcha.html",
    "javascript:alert(1)",
  ])("rejects an unsafe or missing host: %s", (url) => {
    expect(() => captchaFrameUrl(url, "site", "nonce")).toThrow();
  });

  it("rejects stale and malformed messages", () => {
    const token = {
      type: "moksha-captcha",
      kind: "token",
      nonce: "current",
      value: "response",
    };
    expect(readCaptchaFrameMessage(token, "current")).toEqual({
      kind: "token",
      value: "response",
    });
    for (const data of [
      null,
      "token",
      { ...token, nonce: "previous" },
      { ...token, type: "other" },
      { ...token, value: "" },
      { ...token, value: 123 },
      { ...token, kind: "command" },
    ]) {
      expect(readCaptchaFrameMessage(data, "current")).toBeNull();
    }
  });
});

it("requires the configured iframe window and origin as well as its nonce", () => {
  const frame = {} as Window;
  const data = {
    type: "moksha-captcha",
    kind: "token",
    nonce: "n",
    value: "token",
  };
  const event = {
    source: frame,
    origin: "https://helper.test",
    data,
  } as MessageEvent;
  expect(readCaptchaFrameEvent(event, frame, event.origin, "n")).toEqual({
    kind: "token",
    value: "token",
  });
  expect(
    readCaptchaFrameEvent(event, {} as Window, event.origin, "n"),
  ).toBeNull();
  expect(
    readCaptchaFrameEvent(event, frame, "https://other.test", "n"),
  ).toBeNull();
  expect(readCaptchaFrameEvent(event, frame, event.origin, "old")).toBeNull();
});
