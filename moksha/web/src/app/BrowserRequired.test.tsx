import { expect, it } from "vitest";
import { isMobileDevice, browserRequirement } from "./BrowserRequired";

it.each([
  ["Mozilla/5.0 (Linux; Android 14) Firefox/140", 5, true],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari", 5, true],
  ["Mozilla/5.0 (iPad; CPU OS 18_0) Safari", 5, true],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari", 5, true],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140", 10, false],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Firefox/140", 0, false],
  ["Mozilla/5.0 (X11; Linux x86_64) Firefox/140", 0, false],
])(
  "detects a mobile device: %s with %d touch points is %s",
  (userAgent, maxTouchPoints, mobile) => {
    expect(isMobileDevice({ userAgent, maxTouchPoints })).toBe(mobile);
  },
);

it.each([
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
    0,
    "firefox",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
    0,
    "firefox",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    0,
    "firefox",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0",
    0,
    null,
  ],
  ["Mozilla/5.0 (Android 14; Mobile) Firefox/140.0", 5, "mobile"],
])(
  "requires the right browser for %s",
  (userAgent, maxTouchPoints, requirement) => {
    expect(browserRequirement({ userAgent, maxTouchPoints })).toBe(requirement);
  },
);
