import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import BrowserRequired, { isMobileDevice, browserRequirement } from "./BrowserRequired";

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
  const html = renderToStaticMarkup(<BrowserRequired reason="mobile" />);
  expect(html).toContain("Use Firefox on a desktop computer");
  expect(html).toContain("Firefox on a desktop or laptop");
  expect(html).not.toContain("<button");
});

it.each([
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
])("requires Firefox for other desktop browsers: %s", (userAgent) => {
  expect(browserRequirement({ userAgent, maxTouchPoints: 0 })).toBe("firefox");
});
it("allows desktop Firefox and Tor Browser but blocks mobile Firefox", () => {
  expect(browserRequirement({ userAgent: "Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0", maxTouchPoints: 0 })).toBeNull();
  expect(browserRequirement({ userAgent: "Mozilla/5.0 (Android 14; Mobile) Firefox/140.0", maxTouchPoints: 5 })).toBe("mobile");
});
it("explains the Firefox requirement without swap controls", () => {
  const html = renderToStaticMarkup(<BrowserRequired reason="firefox" />);
  expect(html).toContain("Open this page in Firefox");
  expect(html).toContain("Eigenwallet Firefox extension");
  expect(html).not.toContain("<button");
});
