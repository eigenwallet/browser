import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DesktopOnly, { isMobileDevice } from "./DesktopOnly";

it.each([
  ["Mozilla/5.0 (Linux; Android 14) Firefox/140", 5],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari", 5],
  ["Mozilla/5.0 (iPad; CPU OS 18_0) Safari", 5],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari", 5],
])(
  "blocks mobile devices before wallet startup: %s",
  (userAgent, maxTouchPoints) => {
    expect(isMobileDevice({ userAgent, maxTouchPoints })).toBe(true);
  },
);

it.each([
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140", 10],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Firefox/140", 0],
  ["Mozilla/5.0 (X11; Linux x86_64) Firefox/140", 0],
])(
  "allows desktop browsers, including touch laptops: %s",
  (userAgent, maxTouchPoints) => {
    expect(isMobileDevice({ userAgent, maxTouchPoints })).toBe(false);
  },
);

it("asks mobile visitors to switch computers without swap controls", () => {
  const html = renderToStaticMarkup(<DesktopOnly />);
  expect(html).toContain("Switch to a desktop computer");
  expect(html).toContain("Firefox on a desktop or laptop");
  expect(html).not.toContain("<button");
});
