import { afterEach, expect, it, vi } from "vitest";
import {
  answerWebsiteCaptcha,
  clearWebsiteCaptchas,
  dismissWebsiteCaptcha,
  receiveWebsiteCaptcha,
} from "./websiteCaptcha";

const request = {
  requestId: "challenge",
  siteKey: "key",
  nonce: "capability",
  submitted: false,
  error: null,
};

afterEach(() => clearWebsiteCaptchas());

it("answers a delivered CAPTCHA once, with its nonce", () => {
  const respond = vi.fn();
  expect(receiveWebsiteCaptcha({ ...request, extra: "x" }, respond)).toEqual(
    request,
  );

  answerWebsiteCaptcha("challenge", "token");
  answerWebsiteCaptcha("challenge");
  expect(respond.mock.calls).toEqual([
    [{ nonce: "capability", kind: "token", token: "token" }],
  ]);

  receiveWebsiteCaptcha({ ...request, error: "failed" }, respond);
  answerWebsiteCaptcha("challenge");
  expect(respond).toHaveBeenLastCalledWith({
    nonce: "capability",
    kind: "cancel",
  });
});

it("takes no answer for a submitted, dismissed or cleared CAPTCHA", () => {
  const respond = vi.fn();
  receiveWebsiteCaptcha({ ...request, submitted: true }, respond);
  answerWebsiteCaptcha("challenge");
  receiveWebsiteCaptcha(request, respond);
  dismissWebsiteCaptcha("capability");
  answerWebsiteCaptcha("challenge");
  receiveWebsiteCaptcha(request, respond);
  clearWebsiteCaptchas();
  answerWebsiteCaptcha("challenge");
  expect(respond).not.toHaveBeenCalled();
});

it("refuses a request that is not valid", () => {
  expect(() =>
    receiveWebsiteCaptcha({ ...request, nonce: "" }, vi.fn()),
  ).toThrow("Invalid CAPTCHA request");
});
